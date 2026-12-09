const { test } = require('node:test');
const assert = require('node:assert/strict');
global.window = globalThis;
require('../parsers.js');
require('../xcp.js');
require('../uds.js');
require('../live.js');

// Scripted slave uses literal frames from the byte-addressed classic CAN subset.
function peer(script) {
  global.WebSocket = class {
    constructor() {
      this.readyState = 1;
      queueMicrotask(() => this.onopen());
    }
    send(frame) {
      const [expected, reply] = script.shift();
      assert.deepEqual(Array.from(frame.slice(1)), expected);
      if (reply === 'close') return queueMicrotask(() => this.close());
      if (reply === 'timeout') return;
      queueMicrotask(() => this.onmessage({ data: Uint8Array.of(frame[0], ...reply).buffer }));
    }
    close() {
      if (this.readyState !== 1) return;
      this.readyState = 3;
      this.onclose();
    }
  };
  return new XCP.XcpClient();
}

for (const big of [true, false]) {
  test('serialized classic CAN transactions, protocol ' + (big ? 'big' : 'little') + ' endian', async () => {
    const addr = big ? [0x12, 0x34, 0x56, 0x78] : [0x78, 0x56, 0x34, 0x12];
    const script = [
      [[255, 0], [255, 1, +big, 8, ...(big ? [0, 8] : [8, 0]), 0x10, 0x10]],
      [[246, 0, 0, 0, ...addr], [255]],
      [[240, 6, 1, 2, 3, 4, 5, 6], [255]],
      [[240, 1, 7], [255]],
      [[244, 2, 0, 0, ...addr], [255, 0x14, 0]],
      [[246, 0, 0, 0, ...addr], [254, 0x22]],
      [[244, 2, 0, 0, ...addr], [255, 1]],
      [[254], [255]]
    ];
    const client = peer(script);
    assert.equal((await client.connect({ iface: 'pcan' })).maxDto, 8);
    const [, got] = await Promise.all([client.write(0x12345678, [1,2,3,4,5,6,7]), client.read(0x12345678, 2)]);
    assert.deepEqual([...got], [0x14, 0]);
    await assert.rejects(client.write(0x12345678, [1]), /FE 22/);
    await assert.rejects(client.read(0x12345678, 2), /过短/);
    await assert.rejects(client.read(0xffffffff, 2), /地址/);
    client.stopDaq();
    await client.disconnect();
    assert.deepEqual(script, []);
  });
}

for (const event of ['close', 'timeout']) {
  test('pending request settles on ' + event, async () => {
    const client = peer([[[255,0],[255,1,0,8,8,0,0x10,0x10]], [[244,1,0,0,1,0,0,0],event]]);
    await client.connect({ iface: 'pcan' });
    await assert.rejects(client.read(1, 1));
    assert.equal(client.connected, false);
  });
}

test('rejects unsupported negotiation, conversions and out-of-range values', async () => {
  const client = peer([[[255,0],[255,1,2,8,8,0,0x10,0x10]]]);
  await assert.rejects(client.connect({ iface: 'pcan' }), /字节寻址/);
  assert.throws(() => Live.scalarBytes({dt:'UBYTE'}, 300));
  assert.throws(() => Live.scalarBytes({dt:'UWORD'}, 4, {type:'RAT_FUNC'}));
  assert.throws(() => Live.scalarBytes({dt:'A_UINT64'}, 4));
});

test('UDS demo DID access stays isolated from XCP', async () => {
  await Live.connectUds({iface:'demo'});
  assert.equal(Live.protocol(), 'uds');
  await assert.rejects(Live.readChar({a:1, dt:'UBYTE'}), /未连接/);
  const did = Live.udsDids()[0];
  assert.ok((await Live.udsRead(did.id)).length);
  await Live.disconnect();
  assert.equal(Live.protocol(), null);
});

test('stopping a queued poll leaves an in-flight calibration write alone', async () => {
  const client = new XCP.XcpClient();
  await client.connect({iface:'demo'});
  let release;
  const sent = [];
  client.transport.send = async frame => {
    sent.push(frame[0]);
    if (frame[0] === 246) await new Promise(resolve => { release = resolve; });
    return Uint8Array.of(255);
  };
  const write = client.write(256, [0x14, 0]);
  const poll = client.startDaq(['test'], () => assert.fail('stale sample'), {
    test: {a:512, size:1, dt:'UBYTE', littleEndian:true}
  });
  await new Promise(resolve => setImmediate(resolve));
  client.stopDaq();
  release();
  await Promise.all([poll, write]);
  await client.disconnect();
  assert.deepEqual(sent, [246, 240, 254]);
});
