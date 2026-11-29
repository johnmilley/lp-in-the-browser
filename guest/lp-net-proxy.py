#!/usr/bin/env python3
"""HTTPS for lp's online services inside the demo VM.

The VM has no internet. /etc/hosts points the services lp uses (LRCLIB for
lyrics, iTunes for artwork) at 127.0.0.1, where this server terminates TLS
with a certificate from a demo CA that only this VM trusts. Each GET is passed
on as plain HTTP to http://proxy.lab/<host><path>, which the page answers by
fetch()ing the real https:// URL (both services allow cross-origin requests).
lp itself runs unmodified. Runs as root (port 443).
"""
import ssl
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CERT, KEY = "/opt/lp-net/leaf.pem", "/opt/lp-net/leaf.key"
PASS_HEADERS = ("content-type", "cache-control", "etag", "last-modified")
direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        host = (self.headers.get("Host") or "").split(":")[0].lower()
        req = urllib.request.Request(f"http://proxy.lab/{host}{self.path}", headers={"Accept": self.headers.get("Accept", "*/*")})
        try:
            with direct.open(req, timeout=30) as r:
                status, headers, body = r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            status, headers, body = e.code, e.headers, e.read()
        except Exception as e:  # no page answering, timeouts
            status, headers, body = 502, {}, f"lp-net-proxy: {e}\n".encode()
        self.send_response(status)
        for k in PASS_HEADERS:
            v = headers.get(k) if headers else None
            if v:
                self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_HEAD = do_GET

    def log_message(self, *args):
        pass


server = ThreadingHTTPServer(("127.0.0.1", 443), Handler)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(CERT, KEY)
server.socket = ctx.wrap_socket(server.socket, server_side=True)
server.serve_forever()
