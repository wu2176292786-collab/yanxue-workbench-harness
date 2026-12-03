from http.server import BaseHTTPRequestHandler, HTTPServer
import json

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get('content-length', '0'))
        body = self.rfile.read(length)
        if self.path == '/v1/chat/completions':
            req = json.loads(body)
            response = {'id': 'mock-1', 'object': 'chat.completion', 'model': req.get('model'),
                        'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': 'mock-ok'}, 'finish_reason': 'stop'}],
                        'usage': {'prompt_tokens': 3, 'completion_tokens': 1, 'total_tokens': 4}}
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps(response).encode())
            return
        self.send_error(404)

    def log_message(self, fmt, *args):
        print(fmt % args, flush=True)

HTTPServer(('0.0.0.0', 8899), Handler).serve_forever()
