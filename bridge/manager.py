#!/usr/bin/env python3
"""Local manager: serves the UI and can launch the PCAN XCP bridge.

Standard library only for the HTTP part, so `python bridge/manager.py` works
without installing anything. The PCAN bridge is only started on demand and
requires `websockets` + `python-can`.
"""
from __future__ import annotations

import argparse
import json
import os
import secrets
import tempfile
import time
from pathlib import Path
import subprocess
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BRIDGE = os.path.join(ROOT, "bridge", "pcan_bridge.py")

_bridge_proc = None
_bridge_owner = None
_bridge_port = None
_bridge_lock = threading.Lock()


def bridge_status() -> dict:
    with _bridge_lock:
        running = _bridge_proc is not None and _bridge_proc.poll() is None
        return {"running": running, "port": _bridge_port if running else None, "listening": running}


def start_bridge(channel: str, baud: int, master: str, slave: str,
                 mode: str = "xcp", req: str = "0x7E0", resp: str = "0x7E8") -> dict:
    global _bridge_proc, _bridge_owner, _bridge_port
    with _bridge_lock:
        if _bridge_proc is not None and _bridge_proc.poll() is None:
            return {"ok": False, "error": "PCAN 桥接已有活动会话"}
        try:
            import websockets  # noqa: F401
            import can  # noqa: F401
        except ImportError as exc:
            return {"ok": False, "error": f"缺少依赖：{exc.name}（pip install websockets python-can）"}
        cmd = [sys.executable, BRIDGE,
               "--channel", channel, "--baud", str(baud),
               "--master", master, "--slave", slave]
        if mode == "uds":
            cmd += ["--uds", "--port", "8771", "--req", req, "--resp", resp]
        owner = secrets.token_urlsafe(32)
        with tempfile.TemporaryDirectory() as tmp:
            ready = Path(tmp) / "ready"
            env = dict(os.environ, INCA_BRIDGE_OWNER=owner, INCA_BRIDGE_READY=str(ready))
            proc = subprocess.Popen(cmd, cwd=ROOT, env=env)
            try:
                deadline = time.monotonic() + 5
                while proc.poll() is None and time.monotonic() < deadline:
                    if ready.exists():
                        _bridge_proc, _bridge_owner = proc, owner
                        _bridge_port = 8771 if mode == "uds" else 8770
                        return {"ok": True, "owner": owner}
                    time.sleep(0.025)
                return {"ok": False, "error": "PCAN 桥接启动失败或超时"}
            finally:
                if _bridge_proc is not proc:
                    terminate(proc)


def terminate(proc):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def stop_bridge(owner=None) -> dict:
    global _bridge_proc, _bridge_owner
    with _bridge_lock:
        if _bridge_proc is None or _bridge_proc.poll() is not None:
            return {"ok": True}
        if not owner or owner != _bridge_owner:
            return {"ok": False, "error": "桥接属于其他会话"}
        terminate(_bridge_proc)
        _bridge_proc = _bridge_owner = None
        return {"ok": True}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def log_message(self, fmt, *args):  # quieter console
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/health":
            return self._json({"ok": True, "root": ROOT})
        if path == "/api/bridge":
            return self._json(bridge_status())
        return super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        length = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except Exception:
            body = {}
        if path == "/api/bridge/start":
            return self._json(start_bridge(
                body.get("channel", "PCAN_USBBUS1"),
                int(body.get("baud", 250000)),
                body.get("master", "0x520"),
                body.get("slave", "0x525"),
                body.get("mode", "xcp"),
                body.get("req", "0x7E0"),
                body.get("resp", "0x7E8")))
        if path == "/api/bridge/stop":
            return self._json(stop_bridge(body.get("owner")))
        return self._json({"ok": False, "error": "unknown endpoint"}, 404)


def main() -> None:
    ap = argparse.ArgumentParser(description="INCA Like local manager")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8767)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()

    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    url = f"http://{args.host}:{args.port}/"
    print(f"INCA Like running at {url}")
    print("  demo 从站无需桥接；接真实 PCAN 时点 Connect 选 pcan，管理器会自动拉起桥接。")
    if not args.no_browser:
        try:
            import webbrowser
            webbrowser.open(url)
        except Exception:
            pass
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        stop_bridge(_bridge_owner)
        httpd.server_close()


if __name__ == "__main__":
    main()
