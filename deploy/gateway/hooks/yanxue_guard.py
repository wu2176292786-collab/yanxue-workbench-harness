"""Yanxue gateway hooks for LiteLLM (M2 TASK-2.1).

Two jobs, both driven by contract docs/deploy/contracts/instance-gateway.md:

1. Model whitelist (contract §5, §7.1 step 2) — enforced in ``async_pre_call_hook``
   before the request is forwarded. LiteLLM's own unknown-model error is a 400
   ``invalid_request_error``; the contract requires 403 ``model_not_allowed``
   and no upstream traffic.

2. Error normalization (contract §6) — ``async_post_call_failure_hook`` maps a
   native LiteLLM error to the YX envelope where the hook API allows it.
   Measured limits (M2 report, D4): a hook can return a ``ProxyException`` that
   controls HTTP status, message prefix ``[YX:<code>]``, ``type`` and response
   headers — but not the JSON ``error.code`` enum, ``details`` or
   ``request_id``. Those fields are completed by the thin front adapter
   (services/gateway-front). This file never pretends to do more.

Both lists come from the environment so the same image can run dev and prod:

    YX_TEXT_MODEL_IDS=MiniMax-M3.1-Flash,MiniMax-M3,MiniMax-M2.7,MiniMax-M2.7-highspeed
    YX_IMAGE_MODEL_IDS=gpt-image-2.6-flare,gpt-image-2.6-sunburst

P0-1 (2026-12-05): LiteLLM 的主渠道→备用渠道 fallback 会在 router 内部把请求
改名为 ``<model>-backup`` 再调一次，这个内部请求同样会经过本 hook。旧逻辑把
``*-backup`` 当成人可以直接请求的未知模型拒绝，于是「上游抖动」被包装成
「账号没权限」（403 AUTH）。现在 ``<--backup>`` 别名随其主模型一起放行，
但**租户边界不变**：租户只接触 gateway-front，租户请求在那里先按用户可见
模型白名单拦截（gateway-front 的 whitelist 不含 *-backup），而 litellm 只绑
127.0.0.1 与 egress-net，不经 gateway-front 无法到达。所以这里的放行只服务
LiteLLM 的内部 fallback，不会打开任何租户直连通道；未知模型仍然 403。
"""

from __future__ import annotations

import json
import logging
import os
import re
import uuid
import asyncio
from datetime import datetime, time as dtime, timedelta, timezone
from typing import Optional

from litellm.integrations.custom_logger import CustomLogger
from litellm.proxy._types import ProxyException

# Asia/Shanghai has no DST. Fixed offset keeps this dependency-free.
CN_TZ = timezone(timedelta(hours=8))

TEXT_CALL_TYPES = frozenset(
    {
        "completion",
        "acompletion",
        "text_completion",
        "atext_completion",
        "anthropic_messages",
        "aanthropic_messages",
        "responses",
        "aresponses",
    }
)

DEFAULT_TEXT_MODELS = (
    "MiniMax-M3.1-Flash",
    "MiniMax-M3",
    "MiniMax-M2.7",
    "MiniMax-M2.7-highspeed",
)
DEFAULT_IMAGE_MODELS = ("gpt-image-2.6-flare", "gpt-image-2.6-sunburst")

# P1-3（2026-12-05）：用户可读文案。原则是「说人话 + 给下一步」，机器码只
# 留在 code / x-yanxue-error-code / 日志里，不要求用户理解英文缩写。
# 注意：经 gateway-front 的租户响应由 services/gateway-front/src/errors.ts 的
# FRIENDLY 生成，两处必须保持一致（直接访问 litellm 时才用到这里）。
FRIENDLY_MESSAGE = {
    "invalid_request": "请求内容不完整或格式不对，请检查后重试",
    "invalid_api_key": "登录状态已失效，请重新登录后再试",
    "model_not_allowed": "服务临时不可用，已自动重试，请稍后再试",
    "budget_exhausted": "今日成本保护额度已用完，明日 00:00 重置（这是平台成本控制措施，与积分余额无关）",
    "credits_insufficient": "积分余额不足，请充值后继续使用",
    "global_budget_exhausted": "系统本月总额度已用完，暂时只能查看",
    "image_quota_exhausted": "今日生图张数已用完，明日 00:00 重置",
    "rate_limited": "请求太频繁，请稍后再试",
    "concurrency_limited": "还有任务正在进行，请稍后再试",
    "queue_full": "当前排队人数已满，请稍后再试",
    "queue_timeout": "当前使用人数较多，请稍候",
    "upstream_rate_limited": "模型服务繁忙，请稍后重试",
    "upstream_error": "模型服务繁忙，请稍后重试",
    "upstream_timeout": "模型服务响应超时，请稍后重试",
    "image_too_large": "图片太大，请压缩后再试",
    "unsupported_media": "不支持这种图片格式",
    "content_policy": "内容没有通过安全审核，请调整后重试",
    "internal_error": "服务开小差了，请稍后重试",
}

# 每个错误给一个用户可执行的动作；gateway-front 会把它放进 details.action，
# 便于前端/客服判断是「重试」「等额度重置」还是「联系客服」。
NEXT_ACTION = {
    "invalid_request": "edit_and_retry",
    "invalid_api_key": "sign_in_again",
    "model_not_allowed": "retry",
    "budget_exhausted": "wait_until_reset",
    "credits_insufficient": "recharge",
    "global_budget_exhausted": "wait_until_reset",
    "image_quota_exhausted": "wait_until_reset",
    "rate_limited": "retry",
    "concurrency_limited": "retry",
    "queue_full": "retry",
    "queue_timeout": "retry",
    "upstream_rate_limited": "retry",
    "upstream_error": "retry",
    "upstream_timeout": "retry",
    "image_too_large": "edit_and_retry",
    "unsupported_media": "edit_and_retry",
    "content_policy": "edit_and_retry",
    "internal_error": "retry_or_contact_support",
}

logger = logging.getLogger("yanxue_guard")
BACKUP_SUFFIX = "-backup"

RETRYABLE = {
    "rate_limited": 1,
    "concurrency_limited": 2,
    "queue_full": 10,
    "queue_timeout": 5,
    "upstream_rate_limited": 5,
    "upstream_error": 5,
    "upstream_timeout": 5,
    "internal_error": 5,
}

def _budget_enabled() -> bool:
    return bool(os.environ.get("YX_BUDGET_URL", "").strip() and os.environ.get("YX_BUDGET_TOKEN", "").strip())

async def _budget_call(path: str, payload: dict) -> dict:
    """Small stdlib client kept outside LiteLLM's accounting path. A reserve failure fails closed."""
    import urllib.request
    url = os.environ["YX_BUDGET_URL"].rstrip("/") + path
    body = json.dumps(payload).encode("utf-8")
    def request() -> dict:
        req = urllib.request.Request(url, body, {"content-type": "application/json", "x-yx-budget-token": os.environ["YX_BUDGET_TOKEN"]}, method="POST")
        with urllib.request.urlopen(req, timeout=3) as response:
            return json.loads(response.read().decode("utf-8"))
    return await asyncio.to_thread(request)

def _budget_user(key: object) -> str:
    # LiteLLM 传的是 UserAPIKeyAuth（pydantic 对象）而非 dict——
    # isinstance(dict) 永远为假曾导致全量流量 401（2026-12-06 仿真实测）。
    # 属性与字典两路都试，并兜底 metadata.yanxue_user_id（铸key时双重携带）。
    for name in ("user_id", "user", "tenant_id"):
        value = None
        if isinstance(key, dict):
            value = key.get(name)
        if value is None:
            value = getattr(key, name, None)
        if isinstance(value, str) and value:
            return value
    metadata = None
    if isinstance(key, dict):
        metadata = key.get("metadata")
    if metadata is None:
        metadata = getattr(key, "metadata", None)
    if isinstance(metadata, dict):
        value = metadata.get("yanxue_user_id")
        if isinstance(value, str) and value:
            return value
    return ""


def _csv_env(name: str, default: tuple[str, ...]) -> tuple[str, ...]:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    return tuple(item.strip() for item in raw.split(",") if item.strip())


TEXT_MODELS = _csv_env("YX_TEXT_MODEL_IDS", DEFAULT_TEXT_MODELS)
IMAGE_MODELS = _csv_env("YX_IMAGE_MODEL_IDS", DEFAULT_IMAGE_MODELS)

# 平台级模型目录（2026-12-04）：管理台加模型后，Spawner 更新 catalog.json；
# 这里按 mtime 缓存读取，网关不重启即可放行新模型名。读不到时回落到 env。
_CATALOG_PATH = os.environ.get("YX_PLATFORM_CATALOG_PATH", "").strip()
_catalog_cache: dict[str, object] = {"mtime": None, "text": TEXT_MODELS, "image": IMAGE_MODELS}


def _model_lists() -> tuple[tuple[str, ...], tuple[str, ...]]:
    if not _CATALOG_PATH:
        return TEXT_MODELS, IMAGE_MODELS
    try:
        mtime = os.stat(_CATALOG_PATH).st_mtime_ns
        if _catalog_cache["mtime"] != mtime:
            with open(_CATALOG_PATH, "r", encoding="utf-8") as handle:
                payload = json.load(handle)
            text: list[str] = []
            image: list[str] = []
            for item in payload.get("models", []):
                model_id = item.get("id")
                if not isinstance(model_id, str) or not model_id:
                    continue
                if item.get("kind") == "image":
                    image.append(model_id)
                elif item.get("kind") == "text":
                    text.append(model_id)
            if text or image:
                _catalog_cache["text"] = tuple(text)
                _catalog_cache["image"] = tuple(image)
            _catalog_cache["mtime"] = mtime
    except Exception:
        # 目录文件缺失/损坏不能影响既有白名单。
        pass
    return (
        _catalog_cache["text"],  # type: ignore[return-value]
        _catalog_cache["image"],  # type: ignore[return-value]
    )


def _with_fallbacks(models: tuple[str, ...]) -> tuple[str, ...]:
    """用户可见模型 + 它们对应的内部 fallback 别名（``<model>-backup``）。

    别名只在「主模型本身被放行」时才会派生，未知模型没有任何别名；这样
    ``evil-backup`` 之类仍然被拒绝，白名单语义没有被放宽成「任何带 backup
    后缀的名字都行」。
    """
    return models + tuple(f"{model}{BACKUP_SUFFIX}" for model in models)


def _is_backup_of(model: str, models: tuple[str, ...]) -> bool:
    return model.endswith(BACKUP_SUFFIX) and model[: -len(BACKUP_SUFFIX)] in models


def _seconds_until_midnight_cn() -> int:
    now = datetime.now(CN_TZ)
    tomorrow = (now + timedelta(days=1)).date()
    midnight = datetime.combine(tomorrow, dtime(0, 0, 0), tzinfo=CN_TZ)
    return max(1, int((midnight - now).total_seconds()))


def _request_id(request_data: dict) -> str:
    existing = request_data.get("litellm_call_id") or request_data.get("x-request-id")
    if isinstance(existing, str) and existing.startswith("req_") and len(existing) <= 64:
        return existing
    token = uuid.uuid4().hex.upper()[:26]
    return f"req_{token}"


def _error_headers(code: str, request_data: dict) -> dict[str, str]:
    headers = {
        "x-yanxue-error-code": code,
        "x-request-id": _request_id(request_data),
    }
    retry_after = RETRYABLE.get(code)
    if code in ("budget_exhausted", "image_quota_exhausted"):
        headers["retry-after"] = str(_seconds_until_midnight_cn())
    elif retry_after is not None:
        headers["retry-after"] = str(retry_after)
    return headers


# ── 上游 400 的原因透传（2026-12-11）──────────────────────────────────────
# 与 services/gateway-front/src/errors.ts 的 sanitizeUpstreamMessage /
# classifyInvalidRequest 是同一套规则：经 gateway-front 的租户流量走那份，
# 直接打 litellm 时走这里。两处必须一起改。
_UPSTREAM_DETAIL_MAX = 200

_SIZE_REASON = re.compile(
    r"aspect\s*ratio"
    r"|area\s+must\s+be"
    r"|\bsize\b[^。]{0,60}(must|invalid|unsupported|not\s+supported|between|range|exceed)"
    r"|(invalid|unsupported|not\s+supported)[^。]{0,60}\b(size|resolution|dimensions?)\b"
    r"|\b(size|resolution|dimensions?)\b[^。]{0,40}\d+\s*[x×]\s*\d+"
    r"|宽高比|尺寸|分辨率",
    re.IGNORECASE,
)


def _safe_upstream_detail(raw: str) -> str:
    """上游原文里可能夹着密钥、虚拟钥、内部路径或链接：宁多遮不漏遮。"""
    text = re.sub(r"[\r\n\t]+", " ", raw or "").strip()
    text = re.sub(r"https?://\S+", "[链接]", text, flags=re.IGNORECASE)
    text = re.sub(r"\bBearer\s+\S+", "Bearer [已隐去]", text, flags=re.IGNORECASE)
    text = re.sub(r"\bsk-[A-Za-z0-9_-]{6,}", "[已隐去]", text)
    text = re.sub(
        r'((?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*)("?)[^\s",;)]+\2',
        r"\1[已隐去]",
        text,
        flags=re.IGNORECASE,
    )
    # 32 位以上的裸串（虚拟钥、哈希、JWT 段）一律遮掉。
    text = re.sub(r"\b[A-Za-z0-9_-]{32,}\b", "[已隐去]", text)
    # 绝对路径（/a/b、/a/b/c/）与 Windows 路径。
    text = re.sub(r"(?:/[A-Za-z0-9._-]+){2,}/?", "[路径]", text)
    text = re.sub(r"\b[A-Za-z]:\\[^\s]+", "[路径]", text)
    text = re.sub(r"\s{2,}", " ", text).strip()
    return text[:_UPSTREAM_DETAIL_MAX] + ("…" if len(text) > _UPSTREAM_DETAIL_MAX else "")


def _invalid_request_reason(message: str) -> str:
    """上游 400 是「这个尺寸/比例不行」还是别的参数问题。"""
    return "unsupported_image_size" if _SIZE_REASON.search(message or "") else "invalid_parameters"


def _proxy_error(status: int, code: str, request_data: dict, detail: str = "", reason: str = "") -> ProxyException:
    friendly = reason or FRIENDLY_MESSAGE.get(code, "服务暂时不可用")
    message = f"[YX:{code}] {friendly}"
    if detail:
        # 「原因」型文案用冒号直接接上游原文（原文自带括号时不会被再包一层）；
        # 通用文案后面用括号附上游原因。
        message = f"{message}：{detail}" if reason else f"{message}（{detail}）"
    return ProxyException(
        message=message,
        type="yanxue_gateway_error",
        param=None,
        code=status,
        headers=_error_headers(code, request_data),
        openai_code=code,
    )


def classify_exception(exc: Exception) -> tuple[int, str]:
    """Map a native LiteLLM/Proxy exception to (HTTP status, YX error code).

    Mirrors contract §6.4 measurements: budget -> 422 budget_exceeded,
    rpm -> 429 throttling_error. Anything unrecognised is internal_error 500;
    never claim a more specific cause than the evidence supports.
    """
    exc_type = getattr(exc, "type", None) or type(exc).__name__
    exc_type = str(exc_type)
    lowered_type = exc_type.lower()
    message = str(getattr(exc, "message", "") or exc)
    lowered = message.lower()

    if exc_type == "budget_exceeded" or "budget has been exceeded" in lowered:
        return 422, "budget_exhausted"
    if exc_type == "content_policy_violation" or "content_policy" in lowered:
        return 422, "content_policy"
    # 上游「请求本身不合法」（生图尺寸被拒时 MiniMax 返回的正是 400 +
    # bad_request_error）。原来落到最后的兜底 500 internal_error，用户看到的是
    # 「服务开小差了」，完全看不出是比例问题。
    if lowered_type in ("bad_request_error", "invalid_request_error", "badrequesterror", "invalidrequesterror") or getattr(exc, "status_code", None) == 400:
        return 400, "invalid_request"
    if exc_type in ("throttling_error", "rate_limit_error") or "rate limit" in lowered:
        return 429, "rate_limited"
    if exc_type in ("authentication_error", "invalid_api_key") or "invalid api key" in lowered:
        return 401, "invalid_api_key"
    if exc_type == "model_not_allowed":
        return 403, "model_not_allowed"
    if exc_type in ("timeout", "timeout_error") or "timeout" in lowered:
        return 504, "upstream_timeout"
    # P1-3：LiteLLM 抛出的类名是 CamelCase（InternalServerError /
    # MidStreamFallbackError），且流中断会被包一层。按大小写不敏感匹配，
    # 否则上游 500 会被归成 internal_error，文案就变成不准确的「服务异常」。
    if (
        "internal_server" in lowered_type
        or "midstreamfallback" in lowered_type
        or "internal server error" in lowered
        or "service_unavailable" in lowered_type
        or "apiconnection" in lowered_type
        or lowered_type in ("api_error", "upstream_error", "upstream_error_exception")
    ):
        return 502, "upstream_error"
    return 500, "internal_error"


class YanxueGuard(CustomLogger):
    """Model whitelist + error envelope, contract §5/§6."""

    async def async_pre_call_hook(
        self,
        user_api_key_dict,
        cache,
        data: dict,
        call_type: str,
    ):
        model = data.get("model")
        if not isinstance(model, str) or not model:
            return data

        # 先校验调用类型与模型白名单，再预留积分（避免非法/越权请求误冻结余额）。
        text_models, image_models = _model_lists()
        if "image" in str(call_type):
            allowed_base = image_models
            other_base = _with_fallbacks(text_models)
            category = "生图"
        elif str(call_type) in TEXT_CALL_TYPES:
            allowed_base = text_models
            other_base = _with_fallbacks(image_models)
            category = "文本"
        else:
            # Unsupported call type (embeddings, audio, ...): reject explicitly
            # instead of silently forwarding to a provider that may bill us.
            return _proxy_error(400, "invalid_request", data, f"不支持的调用类型：{call_type}")

        # 主模型被放行时，LiteLLM 内部的 <model>-backup 也放行（P0-1）。
        allowed = _with_fallbacks(allowed_base)

        if model not in allowed:
            if model in other_base:
                # Contract §5.3: endpoint/model category mismatch is a 400,
                # not a whitelist denial.
                return _proxy_error(400, "invalid_request", data, "模型类别与调用端点不匹配")
            return _proxy_error(403, "model_not_allowed", data, f"模型 {model} 不属于可用的{category}模型")

        # LiteLLM invokes this hook for every router attempt, including fallback
        # attempts. Each attempt gets its own idempotent reservation.
        if _budget_enabled():
            user_id = _budget_user(user_api_key_dict)
            if not user_id:
                return _proxy_error(401, "invalid_api_key", data)
            request_id = _request_id(data)
            # 按调用类型分档预留：生图按请求张数 n 乘算，防止 n>1 绕过单张预留欠费透支。
            if "image" in str(call_type):
                try:
                    n_req = int(data.get("n") or 1)
                except (TypeError, ValueError):
                    n_req = 1
                n_req = max(1, min(10, n_req))
                estimate = float(os.environ.get("YX_BUDGET_RESERVE_IMAGE", "12")) * n_req
            else:
                estimate = float(os.environ.get("YX_BUDGET_RESERVE_TEXT", "5"))
            try:
                reservation = await _budget_call("/internal/credits/reserve", {"userId": user_id, "tenantId": user_id, "amountCredits": estimate, "idempotencyKey": f"gateway:{request_id}:{model}"})
                data["yx_budget_reservation_id"] = reservation.get("id")
            except Exception as exc:
                logger.warning("budget reserve rejected request_id=%s kind=%s", request_id, type(exc).__name__)
                return _proxy_error(402, "credits_insufficient", data)

        return data

    async def async_post_call_success_hook(self, data, user_api_key_dict, response, **kwargs):
        reservation_id = data.get("yx_budget_reservation_id") if isinstance(data, dict) else None
        if _budget_enabled() and isinstance(reservation_id, str):
            usage = getattr(response, "usage", None)
            if usage is None and isinstance(response, dict):
                usage = response.get("usage")
            if isinstance(usage, dict):
                prompt = usage.get("prompt_tokens", usage.get("input_tokens", 0)) or 0
                completion = usage.get("completion_tokens", usage.get("output_tokens", 0)) or 0
            elif usage is not None:
                prompt = getattr(usage, "prompt_tokens", None)
                if prompt is None:
                    prompt = getattr(usage, "input_tokens", 0) or 0
                completion = getattr(usage, "completion_tokens", None)
                if completion is None:
                    completion = getattr(usage, "output_tokens", 0) or 0
            else:
                prompt = 0
                completion = 0
            # Gateway pricing can be replaced by the authoritative model price
            # later. This value is deliberately configurable for mock tests.
            actual = (float(prompt) + float(completion)) / 1_000_000 * float(os.environ.get("YX_BUDGET_CREDITS_PER_MTOK", "50"))
            try:
                await _budget_call("/internal/credits/settle", {"reservationId": reservation_id, "actualCredits": actual})
            except Exception as exc:
                logger.error("budget settle failed reservation_id=%s kind=%s", reservation_id, type(exc).__name__)

    async def async_post_call_failure_hook(self, request_data, original_exception, user_api_key_dict, traceback_str=None):
        reservation_id = request_data.get("yx_budget_reservation_id") if isinstance(request_data, dict) else None
        if _budget_enabled() and isinstance(reservation_id, str):
            try:
                await _budget_call("/internal/credits/release", {"reservationId": reservation_id})
            except Exception as exc:
                logger.error("budget release failed reservation_id=%s kind=%s", reservation_id, type(exc).__name__)
        status, code = classify_exception(original_exception)
        request_id = _request_id(request_data)
        logger.warning("gateway_upstream_error request_id=%s yx_code=%s http_status=%s original_type=%s original_message=%s", request_id, code, status, type(original_exception).__name__, str(getattr(original_exception, "message", "") or original_exception)[:500].replace("\n", " "))
        if code == "invalid_request" and status == 400:
            raw = str(getattr(original_exception, "message", "") or original_exception)
            detail = _safe_upstream_detail(raw)
            if detail:
                if _invalid_request_reason(raw) == "unsupported_image_size":
                    return _proxy_error(status, code, request_data, detail, reason="该模型不支持这个尺寸/比例")
                return _proxy_error(status, code, request_data, f"上游原因：{detail}")
        return _proxy_error(status, code, request_data)

    async def async_post_call_response_headers_hook(
        self,
        data: dict,
        user_api_key_dict,
        response,
        request_headers: Optional[dict[str, str]] = None,
        litellm_call_info: Optional[dict[str, object]] = None,
    ) -> Optional[dict[str, str]]:
        headers = {"x-request-id": _request_id(data)}
        max_budget = getattr(user_api_key_dict, "max_budget", None)
        spend = getattr(user_api_key_dict, "spend", None)
        rate = os.environ.get("YX_USD_PER_CNY", "").strip()
        if max_budget is not None and spend is not None and rate:
            try:
                remaining_usd = max(float(max_budget) - float(spend), 0.0)
                headers["x-yanxue-budget-remaining-cny"] = f"{remaining_usd / float(rate):.2f}"
            except (TypeError, ValueError, ZeroDivisionError):
                pass
        return headers


proxy_handler_instance = YanxueGuard()
