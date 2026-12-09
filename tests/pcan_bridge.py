"""Test actual bridge framing in a worker thread, without python-can or hardware."""
import asyncio
import importlib.util
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

spec = importlib.util.spec_from_file_location("bridge_under_test", Path(__file__).resolve().parents[1] / "bridge/pcan_bridge.py")
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


class BridgeTest(unittest.IsolatedAsyncioTestCase):
    async def test_wire(self):
        bus = Mock()
        bus.recv.side_effect = [SimpleNamespace(arbitration_id=0x321, data=b"ignored"),
                                SimpleNamespace(arbitration_id=0x322, data=bytes.fromhex("ff 01 00 08 08 00 10 10"))]
        can = SimpleNamespace(Bus=lambda **kw: bus, Message=lambda **kw: SimpleNamespace(**kw))
        with patch.dict(sys.modules, can=can):
            link = bridge.XcpCan("fake", 500000, 0x320, 0x322)
            response = await asyncio.to_thread(link.request, bytes.fromhex("ff 00"))
            msg = bus.send.call_args.args[0]
            self.assertEqual((msg.arbitration_id, msg.data), (0x320, bytes.fromhex("ff 00")))
            self.assertEqual(response, bytes.fromhex("ff 01 00 08 08 00 10 10"))
            with self.assertRaises(ValueError):
                link.request(bytes(9))
            bus.send.assert_called_once()
            self.assertIsNone(await asyncio.to_thread(link._recv, 0))

    async def test_websocket_sequence_and_timeout(self):
        class Socket:
            send = AsyncMock()
            close = AsyncMock()

            async def __aiter__(self):
                for frame in [bytes.fromhex("71 ff 00"), bytes.fromhex("72 fd")]:
                    yield frame

        socket = Socket()
        link = Mock()
        link.request.side_effect = [bytes.fromhex("ff 01 00 08 08 00 10 10"), None]
        await bridge.Session(link, socket).reader()
        self.assertEqual([call.args[0] for call in link.request.call_args_list],
                         [bytes.fromhex("ff 00"), bytes.fromhex("fd")])
        socket.send.assert_awaited_once_with(bytes.fromhex("71 ff 01 00 08 08 00 10 10"))
        socket.close.assert_awaited_once_with(code=1011, reason="XCP response timeout")



if __name__ == "__main__":
    unittest.main()
