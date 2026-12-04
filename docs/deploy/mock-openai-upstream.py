"""Local OpenAI-compatible mock upstream for SPIKE-04.

Supports the three shapes dsh-image-gen and LiteLLM exercise:
  POST /v1/chat/completions   JSON   -> chat.completion
  POST /v1/images/generations JSON   -> images response with n entries
  POST /v1/images/edits       multipart/form-data -> images response (1 item)

Every request is appended as one JSON line to MOCK_LOG (default
/tmp/spike04/mock-upstream.jsonl) with method, path, content-type, body
length, body sha256 and a small parsed summary. That log is the evidence
that LiteLLM forwarded the request, including whether the multipart body
arrived byte-identical (sha256 of the raw body).

Stdlib only; no cgi (removed in Python 3.13) — a minimal multipart splitter
is used instead.
"""

import hashlib
import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOG_PATH = os.environ.get("MOCK_LOG", "/tmp/spike04/mock-upstream.jsonl")
HOST = os.environ.get("MOCK_HOST", "0.0.0.0")
PORT = int(os.environ.get("MOCK_PORT", "8899"))

# Shaped like a real gpt-image response so token-priced image budgets can be
# exercised. Values are arbitrary but fixed.
MOCK_IMAGE_USAGE = {
    "input_tokens": 12,
    "input_tokens_details": {"image_tokens": 0, "text_tokens": 12},
    "output_tokens": 100,
    "total_tokens": 112,
}


def log_record(record):
    os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
    with open(LOG_PATH, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(record, ensure_ascii=False) + "\n")


def parse_multipart(content_type, body):
    """Return {field_name: {"filename": str|None, "size": int}} plus raw parts."""
    boundary = None
    for piece in content_type.split(";"):
        piece = piece.strip()
        if piece.startswith("boundary="):
            boundary = piece[len("boundary="):].strip('"')
    if not boundary:
        return {}, []
    sep = b"--" + boundary.encode()
    fields = {}
    parts = []
    for chunk in body.split(sep):
        chunk = chunk.strip(b"\r\n")
        if not chunk or chunk == b"--":
            continue
        if b"\r\n\r\n" not in chunk:
            continue
        raw_headers, content = chunk.split(b"\r\n\r\n", 1)
        headers = {}
        for line in raw_headers.decode("utf-8", "replace").split("\r\n"):
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()
        disposition = headers.get("content-disposition", "")
        name = None
        filename = None
        for item in disposition.split(";"):
            item = item.strip()
            if item.startswith("name="):
                name = item[len("name="):].strip('"')
            elif item.startswith("filename="):
                filename = item[len("filename="):].strip('"')
        if name:
            fields[name] = {"filename": filename, "size": len(content)}
            parts.append((name, filename, content))
    return fields, parts


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _read_body(self):
        length = int(self.headers.get("content-length", "0"))
        return self.rfile.read(length) if length else b""

    def _send_json(self, status, payload):
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Mock-Upstream", "spike04")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            self._send_json(200, {"ok": True})
            return
        if self.path in ("/v1/models", "/models"):
            self._send_json(200, {"object": "list", "data": [
                {"id": "MiniMax-Text-01", "object": "model"},
                {"id": "mock-image-1", "object": "model"},
            ]})
            return
        self._send_json(404, {"error": {"message": "not found", "path": self.path}})

    def do_POST(self):
        body = self._read_body()
        ctype = self.headers.get("content-type", "")
        record = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "method": "POST",
            "path": self.path,
            "content_type": ctype,
            "content_length": len(body),
            "body_sha256": hashlib.sha256(body).hexdigest(),
            "authorization_present": bool(self.headers.get("authorization")),
        }

        if self.path == "/v1/chat/completions":
            try:
                req = json.loads(body or b"{}")
            except json.JSONDecodeError:
                self._send_json(400, {"error": {"message": "invalid json"}})
                return
            record["summary"] = {"model": req.get("model"), "stream": req.get("stream", False)}
            log_record(record)
            if req.get("stream"):
                self._send_stream(req)
                return
            self._send_json(200, {
                "id": "mock-chat-1",
                "object": "chat.completion",
                "created": int(time.time()),
                "model": req.get("model"),
                "choices": [{
                    "index": 0,
                    "message": {"role": "assistant", "content": "mock-ok"},
                    "finish_reason": "stop",
                }],
                "usage": {"prompt_tokens": 3, "completion_tokens": 1, "total_tokens": 4},
            })
            return

        if self.path in ("/v1/images/generations", "/images/generations"):
            try:
                req = json.loads(body or b"{}")
            except json.JSONDecodeError:
                self._send_json(400, {"error": {"message": "invalid json"}})
                return
            n = int(req.get("n") or 1)
            prompt = str(req.get("prompt") or "")
            record["summary"] = {
                "model": req.get("model"), "n": n, "size": req.get("size"),
                "prompt_len": len(prompt),
                "response_format": req.get("response_format"),
            }
            log_record(record)
            # Failure hooks for the TASK-2.5 quota harness. Prompts are the only
            # knob the gateway forwards untouched, so they select the shape.
            if "FAIL500" in prompt:
                self._send_json(500, {"error": {
                    "message": "mock upstream failure", "type": "server_error"}})
                return
            if "EMPTYDATA" in prompt:
                self._send_json(200, {
                    "created": int(time.time()), "data": [], "usage": MOCK_IMAGE_USAGE})
                return
            self._send_json(200, {
                "created": int(time.time()),
                "data": [{"url": f"http://mock.local/generated-{i}.png",
                          "revised_prompt": req.get("prompt")} for i in range(n)],
                # Real gpt-image providers return token usage; LiteLLM prices
                # image models from it. Fixed values keep budget tests stable.
                "usage": MOCK_IMAGE_USAGE,
            })
            return

        if self.path in ("/v1/images/edits", "/images/edits"):
            fields, parts = parse_multipart(ctype, body)
            prompt = next(
                (content.decode("utf-8", "replace") for name, _, content in parts
                 if name == "prompt"),
                "",
            )
            record["summary"] = {
                "multipart_fields": fields,
                "image_part_count": sum(1 for n, _, _ in parts if "image" in n),
            }
            log_record(record)
            if "FAIL500" in prompt:
                self._send_json(500, {"error": {
                    "message": "mock upstream failure", "type": "server_error"}})
                return
            if "EMPTYDATA" in prompt:
                self._send_json(200, {
                    "created": int(time.time()), "data": [], "usage": MOCK_IMAGE_USAGE})
                return
            self._send_json(200, {
                "created": int(time.time()),
                "data": [{"url": "http://mock.local/edited-0.png",
                          "revised_prompt": "mock-edit"}],
                "usage": MOCK_IMAGE_USAGE,
                "mock_received": {
                    "fields": sorted(fields.keys()),
                    "image_part_count": record["summary"]["image_part_count"],
                    "body_sha256": record["body_sha256"],
                },
            })
            return

        if self.path in ("/v1/responses", "/responses"):
            # OpenAI Responses API — LiteLLM 把 Anthropic /v1/messages 翻译成这个
            # 形状再发给 openai/ 上游（云上联调实测，wave2）。最小实现：
            # 非流式返回完整 response 对象；流式发 output_text delta 事件。
            try:
                req = json.loads(body or b"{}")
            except json.JSONDecodeError:
                self._send_json(400, {"error": {"message": "invalid json"}})
                return
            record["summary"] = {"model": req.get("model"), "stream": req.get("stream", False), "api": "responses"}
            log_record(record)
            text = "mock-ok"
            response_obj = {
                "id": "resp-mock-1",
                "object": "response",
                "created_at": int(time.time()),
                "status": "completed",
                "model": req.get("model"),
                "output": [{
                    "type": "message",
                    "id": "msg-mock-1",
                    "status": "completed",
                    "role": "assistant",
                    "content": [{"type": "output_text", "text": text, "annotations": []}],
                }],
                "usage": {"input_tokens": 3, "output_tokens": 1, "total_tokens": 4},
            }
            if req.get("stream"):
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "close")
                self.end_headers()
                created = {
                    "type": "response.created",
                    "response": dict(response_obj, status="in_progress", output=[]),
                    "sequence_number": 0,
                }
                self.wfile.write(b"event: response.created\ndata: " + json.dumps(created).encode() + b"\n\n")
                self.wfile.flush()
                for i, piece in enumerate(("mock", "-ok")):
                    delta = {
                        "type": "response.output_text.delta",
                        "item_id": "msg-mock-1",
                        "output_index": 0,
                        "content_index": 0,
                        "delta": piece,
                        "sequence_number": i + 1,
                    }
                    self.wfile.write(b"event: response.output_text.delta\ndata: " + json.dumps(delta).encode() + b"\n\n")
                    self.wfile.flush()
                done = {
                    "type": "response.completed",
                    "response": response_obj,
                    "sequence_number": 99,
                }
                self.wfile.write(b"event: response.completed\ndata: " + json.dumps(done).encode() + b"\n\n")
                self.wfile.flush()
                self.close_connection = True
                return
            self._send_json(200, response_obj)
            return

        record["summary"] = {"unhandled": True}
        log_record(record)
        self._send_json(404, {"error": {"message": "not found", "path": self.path}})

    def _send_stream(self, req):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        base = {"id": "mock-chat-1", "object": "chat.completion.chunk",
                "created": int(time.time()), "model": req.get("model")}
        for piece in ("mock", "-ok"):
            chunk = dict(base)
            chunk["choices"] = [{"index": 0, "delta": {"content": piece}, "finish_reason": None}]
            self.wfile.write(b"data: " + json.dumps(chunk).encode() + b"\n\n")
            self.wfile.flush()
        final = dict(base)
        final["choices"] = [{"index": 0, "delta": {}, "finish_reason": "stop"}]
        self.wfile.write(b"data: " + json.dumps(final).encode() + b"\n\ndata: [DONE]\n\n")
        self.wfile.flush()
        self.close_connection = True

    def log_message(self, fmt, *args):
        print(fmt % args, flush=True)


if __name__ == "__main__":
    os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
    print(f"mock upstream on {HOST}:{PORT}, log {LOG_PATH}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
