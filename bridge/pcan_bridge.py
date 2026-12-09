#!/usr/bin/env python3
"""PCAN bridge: WebSocket <-> XCP-on-CAN.

The browser sends [seq][xcp frame]; this bridge forwards the frame over the CAN
bus to the slave and returns [seq][response]. The browser serializes calibration and periodic SHORT_UPLOAD reads.

Requires: pip install websockets python-can
PCAN driver: install PEAK's PCAN-Basic (comes with the USB adapter).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
from pathlib import Path
import sys
import time
from typing import Optional

log = logging.getLogger("pcan_bridge")

CMD = {
    "CONNECT": 0xFF, "DISCONNECT": 0xFE, "GET_STATUS": 0xFD,
    "SET_MTA": 0xF6, "UPLOAD": 0xF5, "SHORT_UPLOAD": 0xF4,
    "DOWNLOAD": 0xF0, "SHORT_DOWNLOAD": 0xED, "GET_ID": 0xFA,
}

PID_RES = 0xFF          # positive response packet id
PID_ERR = 0xFE


class XcpCan:
    """Minimal XCP-on-CAN master over python-can."""

    def __init__(self, channel: str, baud: int, master_id: int, slave_id: int):
        import can  # imported lazily so the module loads without python-can
        self.bus = can.Bus(interface="pcan", channel=channel, bitrate=baud)
        self.master_id = master_id
        self.slave_id = slave_id
        self.max_cto = 8

    def close(self) -> None:
        try:
            self.bus.shutdown()
        except Exception:
            pass

    def _send(self, payload: bytes) -> None:
        import can
        if not 1 <= len(payload) <= self.max_cto:
            raise ValueError('invalid classic CAN CTO length')
        data = payload
        msg = can.Message(arbitration_id=self.master_id, data=data,
                          is_extended_id=False)
        self.bus.send(msg)

    def _recv(self, timeout: float = 1.0) -> Optional[bytes]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            msg = self.bus.recv(timeout=0.05)
            if msg is None:
                continue
            if msg.arbitration_id != self.slave_id:
                continue
            data = bytes(msg.data)
            if not data:
                continue
            if data[0] in (PID_RES, PID_ERR):
                return data
        return None

    def request(self, payload: bytes, timeout: float = 1.0) -> Optional[bytes]:
        self._send(payload)
        return self._recv(timeout)

class Session:
    def __init__(self, xcp: XcpCan, ws):
        self.xcp = xcp
        self.ws = ws

    async def reader(self) -> None:
        async for raw in self.ws:
            if not isinstance(raw, bytes) or len(raw) < 2:
                continue
            seq, body = raw[:1], raw[1:]
            res = await asyncio.to_thread(self.xcp.request, body)
            if res is None:
                # A late CAN response has no sequence number. End this session.
                await self.ws.close(code=1011, reason="XCP response timeout")
                return
            await self.ws.send(seq + res)


class UdsIsoTp:
    """Minimal ISO-TP (ISO 15765-2) transport for UDS over classic CAN.

    Single frames up to 7 bytes, plus FirstFrame / FlowControl / ConsecutiveFrame
    for longer payloads (DID reads and 0x36 transfers exceed 7 bytes)."""

    def __init__(self, channel: str, baud: int, req_id: int, resp_id: int,
                 pending_timeout: float = 30.0, pending_step: float = 2.0):
        import can
        self.pending_timeout = pending_timeout
        self.pending_step = pending_step
        self.can = can
        self.bus = can.interface.Bus(channel=channel, bustype="pcan", bitrate=baud)
        self.req_id = req_id
        self.resp_id = resp_id

    def close(self) -> None:
        try:
            self.bus.shutdown()
        except Exception:
            pass

    def _send(self, data: bytes) -> None:
        payload = bytes(data) + b"\xCC" * (8 - len(data))
        self.bus.send(self.can.Message(arbitration_id=self.req_id, data=payload[:8],
                                       is_extended_id=len(hex(self.req_id)) > 5))

    def _recv(self, timeout: float):
        deadline = __import__("time").monotonic() + timeout
        while __import__("time").monotonic() < deadline:
            msg = self.bus.recv(timeout=0.05)
            if msg is None:
                continue
            if msg.arbitration_id != self.resp_id:
                continue
            return bytes(msg.data)
        return None

    def request(self, payload: bytes, timeout: float = 1.5) -> bytes:
        n = len(payload)
        if n <= 7:
            self._send(bytes([n]) + payload)
        else:
            self._send(bytes([0x10 | ((n >> 8) & 0x0F), n & 0xFF]) + payload[:6])
            fc = self._recv(timeout)
            if not fc or (fc[0] & 0xF0) != 0x30:
                raise RuntimeError("未收到流控帧（FlowControl）")
            block = fc[1] or 0
            rest, sn, sent = payload[6:], 1, 0
            while rest:
                chunk, rest = rest[:7], rest[7:]
                self._send(bytes([0x20 | (sn & 0x0F)]) + chunk)
                sn = (sn + 1) & 0x0F
                sent += 1
                if block and sent % block == 0:
                    if not self._recv(timeout):
                        raise RuntimeError("流控等待超时")
        first = self._recv(timeout)
        if not first:
            raise TimeoutError("UDS 无响应")
        res = self._reassemble(first, timeout)
        # 0x78 (responsePending)：ECU 处理耗时时先回挂起，之后直接发最终响应，
        # 不需要（也不应该）重发请求 —— 继续等即可，这是真机擦除/写入的常态。
        waited = 0.0
        while res and len(res) >= 3 and res[0] == 0x7F and res[2] == 0x78:
            waited += timeout
            if waited > self.pending_timeout:
                raise TimeoutError("UDS 响应挂起（0x78）等待超时（%0.1fs）" % self.pending_timeout)
            nxt = self._recv(max(self.pending_step, timeout))
            if not nxt:
                raise TimeoutError("UDS 响应挂起（0x78）后无响应")
            res = self._reassemble(nxt, timeout)
        return res

    def _reassemble(self, first: bytes, timeout: float) -> bytes:
        kind = (first[0] >> 4) & 0x0F
        if kind == 0:
            return first[1:1 + (first[0] & 0x0F)]
        if kind == 1:
            total = ((first[0] & 0x0F) << 8) | first[1]
            data = bytearray(first[2:])
            self._send(bytes([0x30, 0x00, 0x00]))
            while len(data) < total:
                nf = self._recv(timeout)
                if not nf:
                    raise TimeoutError("UDS 多帧接收不完整")
                if (nf[0] & 0xF0) == 0x20:
                    data += nf[1:]
            return bytes(data[:total])
        raise RuntimeError("无法识别的 ISO-TP 帧：0x%02X" % first[0])


async def serve_adapter(args, handle_session):
    import websockets

    owner = os.environ.get("INCA_BRIDGE_OWNER")
    started, finished = asyncio.Event(), asyncio.Event()
    lock = asyncio.Lock()
    async def handler(ws):
        if owner:
            path = ws.request.path if hasattr(ws, "request") else ws.path
            if path != ("/uds/" if args.uds else "/xcp/") + owner or started.is_set():
                await ws.close(code=1008, reason="session does not own this bridge")
                return
        if lock.locked():
            await ws.close(code=1013, reason="adapter busy")
            return
        async with lock:
            started.set()
            try:
                await handle_session(ws)
            finally:
                finished.set()

    async with websockets.serve(handler, args.host, args.port, max_size=1 << 20):
        if not owner:
            await asyncio.Future()
        Path(os.environ["INCA_BRIDGE_READY"]).touch()
        try:
            await asyncio.wait_for(started.wait(), timeout=10)
        except asyncio.TimeoutError:
            return
        await finished.wait()


async def serve_uds(args: argparse.Namespace) -> None:
    async def handle_session(ws):
        uds = await asyncio.to_thread(UdsIsoTp, args.channel, args.baud, args.req, args.resp)
        try:
            if os.environ.get("INCA_BRIDGE_OWNER"):
                await ws.send(json.dumps({"type": "ready"}))
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except Exception:
                    continue
                if msg.get("type") != "uds":
                    continue
                try:
                    req = bytes.fromhex(msg.get("req", ""))
                    res = await asyncio.to_thread(uds.request, req)
                    await ws.send(json.dumps({"type": "uds_res", "data": res.hex().upper()}))
                except Exception as exc:
                    await ws.send(json.dumps({"type": "uds_res", "error": str(exc)}))
        finally:
            uds.close()

    await serve_adapter(args, handle_session)


async def serve(args: argparse.Namespace) -> None:
    async def handle_session(ws):
        try:
            xcp = await asyncio.to_thread(
                XcpCan, args.channel, args.baud, args.master, args.slave)
        except Exception as exc:
            log.error("打开 PCAN 失败（%s）：%s", args.channel, exc)
            await ws.close()
            return
        log.info("PCAN %s @%d, 0x%03X -> 0x%03X", args.channel, args.baud, args.master, args.slave)
        session = Session(xcp, ws)
        try:
            await session.reader()
        finally:
            xcp.close()

    await serve_adapter(args, handle_session)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    ap = argparse.ArgumentParser(description="PCAN <-> XCP WebSocket bridge")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8770)
    ap.add_argument("--channel", default="PCAN_USBBUS1")
    ap.add_argument("--baud", type=int, default=250000)
    ap.add_argument("--master", type=lambda s: int(s, 0), default=0x520)
    ap.add_argument("--slave", type=lambda s: int(s, 0), default=0x525)
    ap.add_argument("--uds", action="store_true", help="以 UDS（诊断）模式运行，而不是 XCP")
    ap.add_argument("--req", type=lambda s: int(s, 0), default=0x7E0)
    ap.add_argument("--resp", type=lambda s: int(s, 0), default=0x7E8)
    args = ap.parse_args()
    try:
        asyncio.run(serve_uds(args) if args.uds else serve(args))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
