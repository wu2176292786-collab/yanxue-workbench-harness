"""yanxue_guard 单元测试（标准库 unittest，无需安装 litellm）。

运行：
    cd deploy/gateway/hooks && python3 -m unittest test_yanxue_guard -v

用最小 stub 顶替 litellm 的两个导入（CustomLogger / ProxyException），
只测本仓库自己的白名单与错误映射逻辑；LiteLLM 的真实行为另由云上集成
验证（docs/deploy/fix-wave1-gateway-20261205.md）。
"""

from __future__ import annotations

import asyncio
import importlib.util
import pathlib
import sys
import types
import unittest

# ── litellm stubs（必须在 import guard 之前放进 sys.modules）──────────────
_litellm = types.ModuleType("litellm")
_integrations = types.ModuleType("litellm.integrations")
_custom_logger = types.ModuleType("litellm.integrations.custom_logger")
_proxy = types.ModuleType("litellm.proxy")
_proxy_types = types.ModuleType("litellm.proxy._types")


class _StubCustomLogger:
    pass


class _StubProxyException(Exception):
    def __init__(self, message="", type="", param=None, code=None, headers=None, openai_code=None):
        super().__init__(message)
        self.message = message
        self.type = type
        self.param = param
        self.code = code
        self.headers = headers or {}
        self.openai_code = openai_code


_custom_logger.CustomLogger = _StubCustomLogger
_proxy_types.ProxyException = _StubProxyException
sys.modules.update({
    "litellm": _litellm,
    "litellm.integrations": _integrations,
    "litellm.integrations.custom_logger": _custom_logger,
    "litellm.proxy": _proxy,
    "litellm.proxy._types": _proxy_types,
})

_GUARD_PATH = pathlib.Path(__file__).with_name("yanxue_guard.py")
_spec = importlib.util.spec_from_file_location("yanxue_guard", _GUARD_PATH)
guard = importlib.util.module_from_spec(_spec)
assert _spec.loader is not None
_spec.loader.exec_module(guard)


def _call(model: str, call_type: str = "acompletion") -> object:
    hook = guard.YanxueGuard()
    return asyncio.run(hook.async_pre_call_hook(None, None, {"model": model}, call_type))


class WhitelistTests(unittest.TestCase):
    def setUp(self) -> None:
        # 固定白名单，不受运行环境 env 影响。
        self._old_text = guard.TEXT_MODELS
        self._old_image = guard.IMAGE_MODELS
        self._old_catalog = guard._CATALOG_PATH
        guard.TEXT_MODELS = ("MiniMax-M3.1-Flash", "MiniMax-M3")
        guard.IMAGE_MODELS = ("gpt-image-2.6-flare",)
        guard._CATALOG_PATH = ""  # 禁用平台目录缓存，保证确定性
        guard._catalog_cache["mtime"] = None

    def tearDown(self) -> None:
        guard.TEXT_MODELS = self._old_text
        guard.IMAGE_MODELS = self._old_image
        guard._CATALOG_PATH = self._old_catalog

    def test_allows_primary_model(self):
        data = {"model": "MiniMax-M3.1-Flash"}
        result = asyncio.run(
            guard.YanxueGuard().async_pre_call_hook(None, None, data, "acompletion")
        )
        self.assertIs(result, data)

    def test_allows_backup_alias_of_allowed_text_model(self):
        """P0-1：LiteLLM 内部 fallback 的 <model>-backup 必须放行。"""
        data = {"model": "MiniMax-M3.1-Flash-backup"}
        result = asyncio.run(
            guard.YanxueGuard().async_pre_call_hook(None, None, data, "acompletion")
        )
        self.assertIs(result, data)

    def test_allows_backup_alias_of_allowed_image_model(self):
        data = {"model": "gpt-image-2.6-flare-backup"}
        result = asyncio.run(
            guard.YanxueGuard().async_pre_call_hook(None, None, data, "image_generation")
        )
        self.assertIs(result, data)

    def test_rejects_unknown_backup_alias(self):
        """别名只从已放行的主模型派生，不能凭空造一个 *-backup 绕过白名单。"""
        result = _call("gpt-4o-backup")
        self.assertIsInstance(result, _StubProxyException)
        self.assertIn("model_not_allowed", str(result.message))
        self.assertEqual(result.headers["x-yanxue-error-code"], "model_not_allowed")

    def test_rejects_arbitrary_model(self):
        result = _call("gpt-4o")
        self.assertIsInstance(result, _StubProxyException)
        self.assertIn("model_not_allowed", str(result.message))

    def test_wrong_category_is_invalid_request(self):
        result = _call("gpt-image-2.6-flare", "acompletion")
        self.assertIsInstance(result, _StubProxyException)
        self.assertIn("invalid_request", str(result.message))

    def test_image_backup_on_text_endpoint_is_wrong_category(self):
        result = _call("gpt-image-2.6-flare-backup", "acompletion")
        self.assertIsInstance(result, _StubProxyException)
        self.assertIn("invalid_request", str(result.message))


class ClassificationTests(unittest.TestCase):
    def test_camelcase_internal_server_error_is_upstream_error(self):
        class InternalServerError(Exception):
            pass

        status, code = guard.classify_exception(
            InternalServerError("OpenAIException - Internal server error. Please retry your request.")
        )
        self.assertEqual((status, code), (502, "upstream_error"))

    def test_midstream_fallback_error_is_upstream_error(self):
        class MidStreamFallbackError(Exception):
            pass

        status, code = guard.classify_exception(
            MidStreamFallbackError("litellm.InternalServerError: ...")
        )
        self.assertEqual((status, code), (502, "upstream_error"))

    def test_content_policy_400_stays_content_policy(self):
        """400 的归类放在内容审核之后：带 content_policy 的 400 不能被当成参数问题。"""

        class ContentPolicyViolation(Exception):
            type = "content_policy_violation"
            status_code = 400

        status, code = guard.classify_exception(ContentPolicyViolation("content policy violation"))
        self.assertEqual((status, code), (422, "content_policy"))

    def test_timeout_is_upstream_timeout(self):
        status, code = guard.classify_exception(TimeoutError("upstream timeout"))
        self.assertEqual((status, code), (504, "upstream_timeout"))

    def test_budget_is_budget_exhausted(self):
        class BudgetExceeded(Exception):
            type = "budget_exceeded"

        status, code = guard.classify_exception(BudgetExceeded("nope"))
        self.assertEqual((status, code), (422, "budget_exhausted"))


class BadRequestPassthroughTests(unittest.TestCase):
    """上游 400 的原因要能传到用户看得见的地方（2026-12-11 比例修复）。"""

    H3_MESSAGE = "invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1 (2013)"

    @staticmethod
    def _bad_request(message: str):
        class BadRequestError(Exception):
            type = "bad_request_error"
            status_code = 400

            def __init__(self, text: str) -> None:
                super().__init__(text)
                self.message = text

        return BadRequestError(message)

    def _failure(self, exc):
        hook = guard.YanxueGuard()
        return asyncio.run(hook.async_post_call_failure_hook({}, exc, None))

    def test_bad_request_is_400_invalid_request(self):
        status, code = guard.classify_exception(self._bad_request(self.H3_MESSAGE))
        self.assertEqual((status, code), (400, "invalid_request"))

    def test_camelcase_bad_request_class_is_also_matched(self):
        class BadRequestError(Exception):
            pass

        status, code = guard.classify_exception(BadRequestError(self.H3_MESSAGE))
        self.assertEqual((status, code), (400, "invalid_request"))

    def test_size_reason_reaches_the_user(self):
        result = self._failure(self._bad_request(self.H3_MESSAGE))
        self.assertEqual(result.code, 400)
        self.assertEqual(result.headers["x-yanxue-error-code"], "invalid_request")
        self.assertEqual(
            result.message,
            "[YX:invalid_request] 该模型不支持这个尺寸/比例：" + self.H3_MESSAGE,
        )

    def test_other_400_keeps_friendly_text_and_appends_reason(self):
        result = self._failure(self._bad_request("Missing required parameter: 'prompt'"))
        self.assertEqual(
            result.message,
            "[YX:invalid_request] 请求内容不完整或格式不对，请检查后重试（上游原因：Missing required parameter: 'prompt'）",
        )

    def test_secrets_paths_and_links_are_redacted(self):
        # 假值，形状分别对应虚拟钥、Bearer 头、32 位以上裸串、内网地址、镜像内绝对路径。
        fake_key = "sk-fakefakefake123456"
        fake_bearer = "FAKE-BEARER-TOKEN-abcdef"
        fake_hash = "0123456789abcdef0123456789abcdef0123456789abcdef"
        leaky = (
            "invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1; "
            f"retry with api_key={fake_key}, Authorization: Bearer {fake_bearer} "
            "at http://10.0.0.7:4000/v1/images/generations "
            f"(config /data/dsh-home/platform/bundle/cordis.patch.yml) hash {fake_hash}"
        )
        result = self._failure(self._bad_request(leaky))
        self.assertIn("aspect ratio must be within 1:3 and 3:1", result.message)
        for secret in (fake_key, fake_bearer, fake_hash, "10.0.0.7", "/data/dsh-home", "cordis.patch.yml"):
            self.assertNotIn(secret, result.message)
        self.assertIn("[已隐去]", result.message)
        self.assertIn("[路径]", result.message)
        self.assertIn("[链接]", result.message)

    def test_detail_is_truncated(self):
        long_message = "参数错误 " * 100
        detail = guard._safe_upstream_detail(long_message)
        self.assertEqual(len(detail), 201)
        self.assertTrue(detail.endswith("…"))
        self.assertEqual(guard._safe_upstream_detail("a\r\nb\tc"), "a b c")

    def test_reason_classification(self):
        self.assertEqual(guard._invalid_request_reason(self.H3_MESSAGE), "unsupported_image_size")
        self.assertEqual(
            guard._invalid_request_reason("invalid params, size 1024x342: area must be between 655360 and 20000000 (2013)"),
            "unsupported_image_size",
        )
        self.assertEqual(guard._invalid_request_reason("Missing required parameter: 'prompt'"), "invalid_parameters")


class MessageTests(unittest.TestCase):
    def test_model_not_allowed_is_not_account_blame(self):
        """P1-3：用户不该看到「账号没有权限」这种误导性文案。"""
        message = guard.FRIENDLY_MESSAGE["model_not_allowed"]
        self.assertIn("稍后", message)
        self.assertNotIn("权限", message)

    def test_hook_lists_have_human_readable_next_step(self):
        for code in guard.FRIENDLY_MESSAGE:
            self.assertIn(code, guard.NEXT_ACTION, f"missing next action for {code}")
            self.assertTrue(guard.FRIENDLY_MESSAGE[code].strip())


if __name__ == "__main__":
    unittest.main()
