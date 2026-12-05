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

    def test_timeout_is_upstream_timeout(self):
        status, code = guard.classify_exception(TimeoutError("upstream timeout"))
        self.assertEqual((status, code), (504, "upstream_timeout"))

    def test_budget_is_budget_exhausted(self):
        class BudgetExceeded(Exception):
            type = "budget_exceeded"

        status, code = guard.classify_exception(BudgetExceeded("nope"))
        self.assertEqual((status, code), (422, "budget_exhausted"))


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
