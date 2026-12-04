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
"""

from __future__ import annotations

import json
import os
import uuid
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

FRIENDLY_MESSAGE = {
    "invalid_request": "请求内容不完整或格式不对，请检查后重试",
    "invalid_api_key": "登录凭据已失效，请重新登录",
    "model_not_allowed": "当前账号没有使用该模型的权限",
    "budget_exhausted": "今日额度已用完，明日 00:00 重置",
    "global_budget_exhausted": "系统本月总额度已用完，暂时只能查看",
    "image_quota_exhausted": "今日生图张数已用完，明日 00:00 重置",
    "rate_limited": "请求太频繁，请稍后再试",
    "concurrency_limited": "还有任务正在进行，请稍后再试",
    "queue_full": "当前排队人数已满，请稍后再试",
    "queue_timeout": "排队时间过长，请稍后再试",
    "upstream_rate_limited": "模型服务繁忙，请稍后再试",
    "upstream_error": "模型服务暂时不可用，请稍后再试",
    "upstream_timeout": "模型服务响应超时，请稍后再试",
    "image_too_large": "图片太大，请压缩后再试",
    "unsupported_media": "不支持这种图片格式",
    "content_policy": "内容不符合模型服务的使用规范",
    "internal_error": "服务出现异常，请稍后再试",
}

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


def _proxy_error(status: int, code: str, request_data: dict, detail: str = "") -> ProxyException:
    friendly = FRIENDLY_MESSAGE.get(code, "服务暂时不可用")
    message = f"[YX:{code}] {friendly}"
    if detail:
        message = f"{message}（{detail}）"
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
    message = str(getattr(exc, "message", "") or exc)
    lowered = message.lower()

    if exc_type == "budget_exceeded" or "budget has been exceeded" in lowered:
        return 422, "budget_exhausted"
    if exc_type == "content_policy_violation" or "content_policy" in lowered:
        return 422, "content_policy"
    if exc_type in ("throttling_error", "rate_limit_error") or "rate limit" in lowered:
        return 429, "rate_limited"
    if exc_type in ("authentication_error", "invalid_api_key") or "invalid api key" in lowered:
        return 401, "invalid_api_key"
    if exc_type == "model_not_allowed":
        return 403, "model_not_allowed"
    if exc_type in ("timeout", "timeout_error") or "timeout" in lowered:
        return 504, "upstream_timeout"
    if exc_type in (
        "api_connection_error",
        "service_unavailable_error",
        "internal_server_error",
        "api_error",
        "upstream_error",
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

        text_models, image_models = _model_lists()
        if "image" in str(call_type):
            allowed = image_models
            category = "生图"
        elif str(call_type) in TEXT_CALL_TYPES:
            allowed = text_models
            category = "文本"
        else:
            # Unsupported call type (embeddings, audio, ...): reject explicitly
            # instead of silently forwarding to a provider that may bill us.
            return _proxy_error(400, "invalid_request", data, f"不支持的调用类型：{call_type}")

        if model not in allowed:
            other = image_models if category == "文本" else text_models
            if model in other:
                # Contract §5.3: endpoint/model category mismatch is a 400,
                # not a whitelist denial.
                return _proxy_error(400, "invalid_request", data, "模型类别与调用端点不匹配")
            return _proxy_error(403, "model_not_allowed", data, f"模型 {model} 不属于可用的{category}模型")

        return data

    async def async_post_call_failure_hook(
        self,
        request_data: dict,
        original_exception: Exception,
        user_api_key_dict,
        traceback_str: Optional[str] = None,
    ) -> Optional[ProxyException]:
        status, code = classify_exception(original_exception)
        # Never pass upstream text through verbatim: it can contain the real
        # upstream key alias or provider internals (contract §1 hard rule 3).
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
