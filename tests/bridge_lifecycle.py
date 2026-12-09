"""Real manager, bridge processes and Chromium; synthetic python-can only."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
from urllib.request import Request, urlopen

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FAKE_CAN = """
import os, time
from pathlib import Path
from types import SimpleNamespace
Message = SimpleNamespace
class Bus:
    def __init__(self, channel, bitrate, **kwargs):
        self.bitrate = bitrate
        self.reply = None
        if Path(os.environ['FAIL_OPEN']).exists():
            raise OSError('synthetic open failure')
    def send(self, msg):
        if self.bitrate == 125000:
            return
        data = bytes.fromhex('ff 01 00 08 08 00 10 10') if msg.data == bytes.fromhex('ff 00') else bytes([255])
        self.reply = Message(arbitration_id=msg.arbitration_id + 5, data=data)
    def recv(self, timeout):
        msg, self.reply = self.reply, None
        if msg is None:
            time.sleep(timeout)
        return msg
    def shutdown(self):
        pass
interface = SimpleNamespace(Bus=Bus)
"""


def exercise(page, base, fail_open):
    def api(action, body=None):
        data = None if body is None else json.dumps(body).encode()
        with urlopen(Request(base + "/api/bridge" + action, data=data,
                             headers={"Content-Type": "application/json"}), timeout=7) as r:
            return json.load(r)

    def xcp(rate=250000, master=0x520, success=True):
        page.click("#btnConnect")
        page.select_option("#connIface", "pcan")
        page.fill("#connBaud", str(rate))
        page.fill("#connMaster", hex(master))
        page.fill("#connSlave", hex(master + 5))
        page.click("#btnConnOk")
        if success:
            page.wait_for_function("Live.protocol() === 'xcp'")
        else:
            page.wait_for_function("document.querySelector('#playInfo').textContent === '连接失败'")

    page.goto(base)
    xcp()
    assert not api("/start", {"channel": "PCAN_USBBUS1", "baud": 250000})["ok"]
    assert not api("/stop", {"owner": "another-session"})["ok"]
    assert page.evaluate("Live.protocol()") == "xcp"
    page.click("#btnConnect")
    xcp()
    page.click("#btnConnect")
    xcp(500000, 0x530)
    page.click("#btnDiag")
    page.select_option("#diagIface", "pcan")
    page.click("#btnDiagConnect")
    page.wait_for_function("Live.protocol() === 'uds'")
    page.click("#btnDiagClose")
    xcp()
    page.click("#btnConnect")
    xcp(125000, success=False)  # silent fake CAN slave
    assert not api("")["running"]
    fail_open.touch()
    page.click("#btnDiag")
    page.click("#btnDiagConnect")
    page.wait_for_function("document.querySelector('#toast').textContent.includes('诊断连接失败')")
    fail_open.unlink()
    assert not api("")["running"]
    page.click("#btnDiagClose")
    xcp()
    page.click("#btnConnect")
    page.wait_for_function("async () => !(await (await fetch('/api/bridge')).json()).running")


if __name__ == "__main__":
    # The application uses these loopback ports. Never contact an existing bridge.
    for port in (8770, 8771):
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", port))
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        (folder / "can.py").write_text(FAKE_CAN)
        fail = folder / "fail-open"
        env = dict(os.environ, PYTHONPATH=os.pathsep.join([tmp, str(ROOT / "bridge")]), FAIL_OPEN=str(fail))
        script = """import manager
server = manager.ThreadingHTTPServer(('127.0.0.1', 0), manager.Handler)
print(server.server_port, flush=True)
try: server.serve_forever()
except KeyboardInterrupt: pass
finally:
    manager.stop_bridge(manager._bridge_owner)
    server.server_close()
"""
        proc = subprocess.Popen([sys.executable, "-c", script], env=env, stdout=subprocess.PIPE, text=True)
        try:
            port = int(proc.stdout.readline())
            with sync_playwright() as pw:
                browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
                page = browser.new_page()
                page.set_default_timeout(8000)
                exercise(page, f"http://127.0.0.1:{port}", fail)
                browser.close()
            print("bridge lifecycle passed")
        finally:
            import signal
            proc.send_signal(signal.SIGINT)
            proc.wait(timeout=8)
