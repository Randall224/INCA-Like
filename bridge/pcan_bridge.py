#!/usr/bin/env python3
"""PCAN bridge: WebSocket <-> XCP-on-CAN.

The browser sends [seq][xcp frame]; this bridge forwards the frame over the CAN
bus to the slave and returns [seq][response]. Signal streaming uses periodic
SHORT_UPLOAD polling, which works on any slave without DAQ configuration.

Requires: pip install websockets python-can
PCAN driver: install PEAK's PCAN-Basic (comes with the USB adapter).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import struct
import sys
from typing import Dict, List, Optional, Tuple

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
        self.mta = 0
        self.max_cto = 8

    def close(self) -> None:
        try:
            self.bus.shutdown()
        except Exception:
            pass

    def _send(self, payload: bytes) -> None:
        import can
        data = bytes([PID_RES]) + payload
        data = data[: self.max_cto]
        msg = can.Message(arbitration_id=self.master_id, data=data,
                          is_extended_id=False)
        self.bus.send(msg)

    def _recv(self, timeout: float = 1.0) -> Optional[bytes]:
        deadline = asyncio.get_event_loop().time() + timeout
        while asyncio.get_event_loop().time() < deadline:
            msg = self.bus.recv(timeout=0.05)
            if msg is None:
                continue
            if msg.arbitration_id != self.slave_id:
                continue
            data = bytes(msg.data)
            if not data:
                continue
            # 保留 CAN 层 PID：浏览器的帧格式是 [PID][CMD][...]（与 demo 从站一致），
            # 这里若剥掉 PID，前端会拿 CMD 当 PID 判断，CONNECT 永远失败。
            if data[0] in (PID_RES, PID_ERR):
                return data
        return None

    def request(self, payload: bytes, timeout: float = 1.0) -> Optional[bytes]:
        self._send(payload)
        return self._recv(timeout)

    def connect(self) -> bool:
        res = self.request(bytes([CMD["CONNECT"], 0x00]))
        if not res or len(res) < 2 or res[1] != CMD["CONNECT"]:
            return False
        # [PID][CONNECT][resource][commMode][maxCTO][maxDTO][protoLen]...
        if len(res) >= 5:
            self.max_cto = res[4] or 8
        return True

    def short_upload(self, addr: int, size: int) -> Optional[bytes]:
        out = bytearray()
        off = 0
        while off < size:
            n = min(7, size - off)
            req = bytes([CMD["SHORT_UPLOAD"], n, 0, 0]) + struct.pack(">I", addr + off)
            res = self.request(req)
            if not res or len(res) < 2 or res[1] != CMD["SHORT_UPLOAD"]:
                return None
            out += res[2:2 + n]
            off += n
        return bytes(out)

    def short_download(self, addr: int, data: bytes) -> bool:
        off = 0
        while off < len(data):
            n = min(7, len(data) - off)
            req = bytes([CMD["SET_MTA"], 0, 0, 0]) + struct.pack(">I", addr + off)
            res = self.request(req)
            if not res or len(res) < 2 or res[1] != CMD["SET_MTA"]:
                return False
            req = bytes([CMD["DOWNLOAD"], n]) + data[off:off + n]
            res = self.request(req)
            if not res or len(res) < 2 or res[1] != CMD["DOWNLOAD"]:
                return False
            off += n
        return True


class Session:
    def __init__(self, xcp: XcpCan, ws):
        self.xcp = xcp
        self.ws = ws
        self.subs: List[Dict] = []
        self.task: Optional[asyncio.Task] = None

    async def reader(self) -> None:
        try:
            async for raw in self.ws:
                if isinstance(raw, str):
                    try:
                        msg = json.loads(raw)
                    except Exception:
                        continue
                    if msg.get("type") == "daq_subscribe":
                        self.subs = msg.get("signals", [])
                        self.start_stream(int(msg.get("period_ms", 50)))
                    elif msg.get("type") == "daq_unsubscribe":
                        self.stop_stream()
                    continue
                if not isinstance(raw, (bytes, bytearray)) or len(raw) < 2:
                    continue
                seq, body = raw[0], bytes(raw[1:])
                try:
                    res = await asyncio.to_thread(self.xcp.request, body)
                except Exception as exc:  # pragma: no cover - hardware path
                    log.warning("XCP request failed: %s", exc)
                    res = None
                payload = bytes([seq]) + (res if res is not None else bytes([PID_ERR]))
                await self.ws.send(payload)
        except Exception as exc:  # pragma: no cover
            log.info("client gone: %s", exc)
        finally:
            self.stop_stream()

    def start_stream(self, period_ms: int) -> None:
        self.stop_stream()
        if not self.subs:
            return

        async def loop() -> None:
            while True:
                snapshot = {}
                for s in self.subs:
                    try:
                        raw = await asyncio.to_thread(
                            self.xcp.short_upload, int(s["address"]), int(s.get("size", 1)))
                    except Exception:
                        raw = None
                    snapshot[s["name"]] = list(raw) if raw else None
                try:
                    await self.ws.send(json.dumps({"daq": snapshot}))
                except Exception:
                    return
                await asyncio.sleep(max(0.01, period_ms / 1000.0))

        self.task = asyncio.ensure_future(loop())

    def stop_stream(self) -> None:
        if self.task:
            self.task.cancel()
            self.task = None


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


async def serve_uds(args: argparse.Namespace) -> None:
    try:
        import websockets
    except ImportError:
        log.error("缺少 websockets：pip install websockets")
        sys.exit(2)

    uds = await asyncio.to_thread(UdsIsoTp, args.channel, args.baud, args.req, args.resp)
    log.info("UDS 桥接：%s @%d, 0x%03X -> 0x%03X", args.channel, args.baud, args.req, args.resp)

    async def handler(ws):
        try:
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
            pass

    async with websockets.serve(handler, args.host, args.port, max_size=1 << 20):
        log.info("UDS bridge listening on ws://%s:%d/uds", args.host, args.port)
        await asyncio.Future()


async def serve(args: argparse.Namespace) -> None:
    try:
        import websockets
    except ImportError:
        log.error("缺少 websockets：pip install websockets")
        sys.exit(2)

    async def handler(ws):
        try:
            xcp = await asyncio.to_thread(
                XcpCan, args.channel, args.baud, args.master, args.slave)
        except Exception as exc:
            log.error("打开 PCAN 失败（%s）：%s", args.channel, exc)
            await ws.close()
            return
        log.info("PCAN %s @%d, 0x%03X -> 0x%03X", args.channel, args.baud, args.master, args.slave)
        if not await asyncio.to_thread(xcp.connect):
            log.error("XCP CONNECT 失败")
            await ws.close()
            return
        session = Session(xcp, ws)
        try:
            await session.reader()
        finally:
            xcp.close()

    async with websockets.serve(handler, args.host, args.port, max_size=1 << 20):
        log.info("XCP bridge listening on ws://%s:%d/xcp", args.host, args.port)
        await asyncio.Future()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    ap = argparse.ArgumentParser(description="PCAN <-> XCP WebSocket bridge")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8770)
    ap.add_argument("--channel", default="PCAN_USBBUS1")
    ap.add_argument("--baud", type=int, default=500000)
    ap.add_argument("--master", type=lambda s: int(s, 0), default=0x671)
    ap.add_argument("--slave", type=lambda s: int(s, 0), default=0x676)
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
