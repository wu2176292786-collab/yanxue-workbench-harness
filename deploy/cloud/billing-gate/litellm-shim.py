"""计费门禁的 LiteLLM 测试替身（测试专用，绝不进生产镜像或生产 compose）。

它不是 LiteLLM：真实的 LiteLLM 服务只在云上 compose 里运行。门禁要验证的是
「计量链路的接线」——请求先经网关前端，计量钩子在上游调用前预留、成功后结算、
失败时释放。这些钩子的**真实代码**（deploy/gateway/hooks/yanxue_guard.py）在这里
被按 LiteLLM 的调用契约原样驱动：

  async_pre_call_hook        —— 转发上游之前，每次请求一次
  async_post_call_success_hook —— 上游成功响应之后
  async_post_call_failure_hook —— 上游失败之后

替身覆盖不了的（明确边界）：
  - LiteLLM 自身的密钥签发/存储/花费账本（虚拟密钥表由门禁脚本注入）；
  - 主渠道→备用渠道的内部 fallback 路由；
  - 响应头钩子（预算提示头在门禁里是良性的，不属于计量断言）。
这些属于「LiteLLM 是否按文档调用钩子」的信任边界，由云上集成验证覆盖。

协议：JSON 行 stdin/stdout，由 node 侧驱动；同时这个进程自己也起一个 HTTP
服务（gateway-front 的 upstreamBase 指向它）。命令：
  serve    {"op":"serve","port":N,"upstreamBase":URL,"budgetUrl":URL,"budgetToken":T,"keys":{...}}
  shutdown {"op":"shutdown"}
key 注册表形状：{"<plain key>": {"userId": "u_...", "master": bool}}
"""

from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import json
import os
import pathlib
import sys
import threading
import types
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# ── litellm stubs（与 deploy/gateway/hooks/test_yanxue_guard.py 同一手法）──────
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

_GUARD_PATH = os.environ.get("YX_GATE_GUARD_PATH", "")
if not _GUARD_PATH:
    _GUARD_PATH = str(pathlib.Path(__file__).resolve().parent.parent.parent / "gateway" / "hooks" / "yanxue_guard.py")
_spec = importlib.util.spec_from_file_location("yanxue_guard", _GUARD_PATH)
guard = importlib.util.module_from_spec(_spec)
assert _spec.loader is not None
_spec.loader.exec_module(guard)


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


STATE: dict = {
    "upstreamBase": "",
    "keys": {},
    "masterKey": "",
}
HOOK = guard.YanxueGuard()
LOOP = asyncio.new_event_loop()


def run_async(coro):
    return asyncio.run_coroutine_threadsafe(coro, LOOP).result(timeout=15)


def key_record(token: str) -> dict:
    entry = STATE["keys"].get(token) or {}
    # 形状对齐 LiteLLM 的 UserAPIKeyAuth：钩子的 _budget_user 两路（属性/字典）都试。
    return {
        "user_id": entry.get("userId", ""),
        "metadata": {"yanxue_user_id": entry.get("userId", "")},
    }


def call_type_for(path: str) -> str:
    if path in ("/v1/messages", "/messages"):
        return "aanthropic_messages"
    if path in ("/v1/images/edits", "/images/edits"):
        return "image_edit"
    if path in ("/v1/images/generations", "/images/generations"):
        return "image_generation"
    return "acompletion"


def forward(method: str, path: str, headers: dict, body: bytes) -> tuple[int, dict, bytes]:
    url = STATE["upstreamBase"].rstrip("/") + path
    req = urllib.request.Request(url, body if body else None, method=method)
    for name, value in headers.items():
        low = name.lower()
        if low in ("host", "content-length", "connection", "authorization", "x-api-key"):
            # 实例的虚拟密钥不转发给上游提供者——真实 LiteLLM 也一样替换掉。
            continue
        req.add_header(name, value)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return resp.status, dict(resp.headers), resp.read()
    except urllib.error.HTTPError as err:
        return err.code, dict(err.headers or {}), err.read()
    except Exception as err:  # 连接级失败：伪装成 502 上游错误
        return 502, {}, json.dumps({"error": {"message": f"shim transport: {type(err).__name__}", "type": "server_error"}}).encode()


def error_body(exc) -> tuple[int, dict, bytes]:
    status = exc.code if isinstance(exc.code, int) else 500
    headers = {str(k).lower(): str(v) for k, v in (exc.headers or {}).items()}
    payload = {"error": {"message": exc.message, "type": exc.type or "yanxue_gateway_error", "code": str(status)}}
    return status, headers, json.dumps(payload).encode()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # 静默：门禁输出保持干净
        return

    def _reply(self, status: int, headers: dict, body: bytes):
        self.send_response(status)
        for name, value in headers.items():
            low = name.lower()
            if low in ("transfer-encoding", "connection", "content-length"):
                continue
            self.send_header(name, value)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _read_body(self) -> bytes:
        length = int(self.headers.get("content-length", "0") or 0)
        return self.rfile.read(length) if length else b""

    def do_GET(self):
        if self.path.startswith("/key/info"):
            auth = self.headers.get("authorization", "")
            token = auth.removeprefix("Bearer ").strip()
            if token != STATE["masterKey"]:
                body = json.dumps({"error": {"message": "invalid master key"}}).encode()
                self._reply(401, {"content-type": "application/json"}, body)
                return
            from urllib.parse import urlparse, parse_qs
            digest = parse_qs(urlparse(self.path).query).get("key", [""])[0]
            owner = ""
            for plain, entry in STATE["keys"].items():
                if sha256(plain) == digest:
                    owner = entry.get("userId", "")
                    break
            if not owner:
                self._reply(404, {"content-type": "application/json"}, b'{"error":{"message":"not found"}}')
                return
            payload = {"info": {"user_id": owner, "metadata": {"yanxue_user_id": owner}, "max_budget": None, "spend": 0}}
            self._reply(200, {"content-type": "application/json"}, json.dumps(payload).encode())
            return
        self._reply(404, {"content-type": "application/json"}, b'{"error":{"message":"not found"}}')

    def do_POST(self):
        body = self._read_body()
        path = self.path.split("?", 1)[0]
        token = (self.headers.get("authorization", "").removeprefix("Bearer ").strip()
                 or self.headers.get("x-api-key", "").strip())
        if token == STATE["masterKey"]:
            # 平台内部调用（master key）绕过计量钩子，与生产一致：master key 不计量。
            status, headers, payload = forward("POST", path, dict(self.headers), body)
            self._reply(status, headers, payload)
            return

        call_type = call_type_for(path)
        request_data: dict = {"model": None}
        content_type = self.headers.get("content-type", "")
        if content_type.startswith("application/json"):
            try:
                request_data = json.loads(body or b"{}")
                if not isinstance(request_data, dict):
                    request_data = {}
            except json.JSONDecodeError:
                request_data = {}
        else:
            # multipart：模型名在表单字段里，钩子只关心 model/n。
            for marker in (b'name="model"',):
                at = body.find(marker)
                if at >= 0:
                    segment = body[at:at + 300].split(b"\r\n\r\n", 1)
                    if len(segment) == 2:
                        request_data["model"] = segment[1].split(b"\r\n", 1)[0].decode("utf-8", "replace").strip()
            request_data.setdefault("n", 1)
        req_id = self.headers.get("x-request-id")
        if req_id:
            request_data["x-request-id"] = req_id

        key = key_record(token)
        try:
            outcome = run_async(HOOK.async_pre_call_hook(key, None, request_data, call_type))
        except Exception as err:  # 钩子自身崩溃 = 计量面失效；如实 500，不静默放行
            payload = json.dumps({"error": {"message": f"hook crashed: {type(err).__name__}", "type": "internal"}}).encode()
            self._reply(500, {"content-type": "application/json"}, payload)
            return
        if not isinstance(outcome, dict):
            status, headers, payload = error_body(outcome)
            self._reply(status, headers, payload)
            return

        status, headers, payload = forward("POST", path, dict(self.headers), body)

        usage_obj = None
        try:
            parsed = json.loads(payload or b"{}")
            usage_obj = parsed.get("usage") if isinstance(parsed, dict) else None
        except json.JSONDecodeError:
            usage_obj = None

        if status < 400:
            try:
                run_async(HOOK.async_post_call_success_hook(request_data, key, {"usage": usage_obj}))
            except Exception:
                pass  # 结算失败只进钩子日志；门禁靠「记录缺失」捕获
        else:
            try:
                run_async(HOOK.async_post_call_failure_hook(request_data, Exception(f"upstream {status}"), key))
            except Exception:
                pass
        self._reply(status, headers, payload)


def serve(config: dict) -> int:
    STATE["upstreamBase"] = config["upstreamBase"]
    STATE["keys"] = config["keys"]
    STATE["masterKey"] = config.get("masterKey", "")
    # 钩子的预算开关完全由 env 驱动（与生产同一个变量名）。
    if config.get("budgetUrl"):
        os.environ["YX_BUDGET_URL"] = config["budgetUrl"]
    else:
        os.environ.pop("YX_BUDGET_URL", None)
    if config.get("budgetToken"):
        os.environ["YX_BUDGET_TOKEN"] = config["budgetToken"]
    else:
        os.environ.pop("YX_BUDGET_TOKEN", None)
    for name in ("YX_BUDGET_RESERVE_IMAGE", "YX_BUDGET_RESERVE_TEXT", "YX_BUDGET_CREDITS_PER_MTOK"):
        if config.get(name):
            os.environ[name] = str(config[name])
    if config.get("textModels"):
        guard.TEXT_MODELS = tuple(config["textModels"])
    if config.get("imageModels"):
        guard.IMAGE_MODELS = tuple(config["imageModels"])
    guard._CATALOG_PATH = ""
    guard._catalog_cache["mtime"] = None

    server = ThreadingHTTPServer(("127.0.0.1", int(config["port"])), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    STATE["server"] = server
    return server.server_address[1]


def loop_thread():
    asyncio.set_event_loop(LOOP)
    LOOP.run_forever()


def main():
    threading.Thread(target=loop_thread, daemon=True).start()
    out = sys.stdout
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            command = json.loads(line)
        except json.JSONDecodeError:
            out.write(json.dumps({"ok": False, "error": "bad json"}) + "\n")
            out.flush()
            continue
        if command.get("op") == "serve":
            port = serve(command)
            out.write(json.dumps({"ok": True, "port": port}) + "\n")
        elif command.get("op") == "shutdown":
            server = STATE.get("server")
            if server:
                server.shutdown()
            out.write(json.dumps({"ok": True}) + "\n")
        else:
            out.write(json.dumps({"ok": False, "error": "unknown op"}) + "\n")
        out.flush()


if __name__ == "__main__":
    main()
