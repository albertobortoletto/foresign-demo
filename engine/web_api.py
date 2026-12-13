"""Browser bridge for the Foresign demo.

On GitHub Pages there is no server: the page runs this Python code in the
browser with Pyodide. handle() answers the same /api/... requests as the
local server, by calling the request handler of app.py without a socket,
so the logic is exactly the one of `python app.py`.
"""
import io

import app


class _Request(app.Handler):
    def __init__(self, path, body):
        data = (body or "").encode("utf-8")
        self.path = path
        self.headers = {"Content-Length": str(len(data))}
        self.rfile = io.BytesIO(data)
        self.wfile = io.BytesIO()
        self.status = 200

    def send_response(self, code, message=None):
        self.status = code

    def send_header(self, keyword, value):
        pass

    def end_headers(self):
        pass


def handle(method, path, body=None):
    """Return (HTTP status, JSON text) for one API request."""
    req = _Request(path, body)
    if method == "POST":
        req.do_POST()
    else:
        req.do_GET()
    return req.status, req.wfile.getvalue().decode("utf-8")
