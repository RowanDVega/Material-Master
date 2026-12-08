"""Compatibility redirector on port 8752 -> unified TaskHub Mesh workbench on port 8750.

Preserves browser hostname (localhost / 127.0.0.1 / 192.168.50.97 / VPN) and translates:
  http://<host>:8752/#<obj>          -> http://<host>:8750/meshes/<obj>
  http://<host>:8752/?obj=<obj>      -> http://<host>:8750/meshes/<obj>
  http://<host>:8752/                -> http://<host>:8750/meshes
Standalone single-run debugging via start_review.sh (e.g. port 8751) continues to use review_server.py.
"""
import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

HTML = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>正在跳转到统一 Mesh 工作台 (8750)…</title>
<script>
(function() {
  var port = "__TARGET_PORT__";
  var proto = location.protocol || "http:";
  var host = location.hostname || "127.0.0.1";
  var base = proto + "//" + host + ":" + port;
  var hash = decodeURIComponent((location.hash || "").replace(/^#/, "")).trim();
  var sp = new URLSearchParams(location.search || "");
  var obj = sp.get("obj") || sp.get("id") || (hash && /^[A-Za-z0-9_\\-]+$/.test(hash) ? hash : "");
  var dest = base + "/meshes" + (obj ? "/" + encodeURIComponent(obj) : "");
  var out = new URLSearchParams();
  if (sp.get("ver") || sp.get("src")) out.set("ver", sp.get("ver") || sp.get("src"));
  if (sp.get("run")) out.set("run", sp.get("run"));
  var qs = out.toString();
  if (qs) dest += "?" + qs;
  location.replace(dest);
})();
</script>
</head>
<body style="font-family:system-ui,sans-serif;padding:32px;color:#4a4843;background:#f5f4ed">
Mesh 审核与资产系统已并入 8750 工作台，正在跳转…
</body>
</html>
"""


class H(BaseHTTPRequestHandler):
    target_port = 8750

    def log_message(self, fmt, *a):
        pass

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/healthz":
            body = json.dumps({"ok": True, "redirect_to_port": self.target_port}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        body = HTML.replace("__TARGET_PORT__", str(self.target_port)).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8752)
    ap.add_argument("--target-port", type=int, default=8750)
    args = ap.parse_args()
    H.target_port = args.target_port
    srv = ThreadingHTTPServer((args.host, args.port), H)
    print(f"8752 compatibility redirector listening on http://{args.host}:{args.port} -> :{args.target_port}/meshes", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
