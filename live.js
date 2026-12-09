/* live.js — online session layer.
   Wraps XCP client so the UI can switch between the in-browser demo slave and
   the Python PCAN bridge without changing call sites. */
(function (global) {
  'use strict';

  var S = {
    opening: false,
    closing: Promise.resolve(),
    owner: null,
    client: null,      // XCP client (null when the session runs over UDS)
    uds: null,         // UDS client
    proto: 'xcp',      // 'xcp' | 'uds'
    connected: false,
    cfg: null,
    daqNames: [],
    onState: null
  };

  function emit() {
    if (S.onState) S.onState({ connected: S.connected, cfg: S.cfg });
  }

  /* For real hardware the local manager starts the PCAN bridge on demand. */
  async function manager(action, body) {
    var response = await fetch('/api/bridge/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('PCAN 管理器未响应');
    var result = await response.json();
    if (!result.ok) throw new Error(result.error || '桥接请求失败');
    return result;
  }

  async function openSession(proto, cfg, data) {
    if (S.opening || S.connected) throw new Error('已有活动连接或连接请求');
    S.opening = true;
    var owner = null;
    var client = proto === 'uds' ? new global.UDS.UdsClient() : new global.XCP.XcpClient();
    try {
      await S.closing;
      if (cfg.iface === 'pcan') {
        var ids = proto === 'uds' ? ['req', 'resp'] : ['master', 'slave'];
        var body = { mode: proto, channel: cfg.channel, baud: cfg.baud };
        ids.forEach(function (id) { body[id] = '0x' + cfg[id].toString(16); });
        owner = (await manager('start', body)).owner;
        if (!owner) throw new Error('管理器未返回会话归属');
        var port = proto === 'uds' ? 8771 : 8770;
        var base = cfg.wsUrl || ('ws://127.0.0.1:' + port + '/' + proto);
        cfg = Object.assign({}, cfg, { managed: true, wsUrl: base + '/' + encodeURIComponent(owner) });
      }
      var info = await client.connect(cfg, data);
      client.onClose = function () {
        if (S.client === client || S.uds === client) disconnect().catch(function () {});
      };
      S.owner = owner; S.cfg = cfg; S.proto = proto;
      if (proto === 'uds') S.uds = client; else S.client = client;
      S.connected = true;
      emit();
      return info;
    } catch (err) {
      if (owner) await manager('stop', { owner: owner });
      throw err;
    } finally {
      S.opening = false;
    }
  }

  function connectUds(cfg) { return openSession('uds', cfg); }
  function udsRead(did) { return S.uds ? S.uds.readDid(did) : Promise.reject(new Error('未连接')); }
  function udsWrite(did, bytes) { return S.uds ? S.uds.writeDid(did, bytes) : Promise.reject(new Error('未连接')); }
  function udsRoutine(rid, sub) { return S.uds ? S.uds.routine(rid, sub) : Promise.reject(new Error('未连接')); }
  function udsTesterPresent() { return S.uds ? S.uds.testerPresent() : Promise.resolve(); }
  function udsFlash(addr, bytes, opts) {
    return S.uds ? S.uds.flash(addr, bytes, opts) : Promise.reject(new Error('未连接'));
  }
  function udsDids() { return S.uds ? S.uds.dids() : []; }
  function protocol() { return S.connected ? S.proto : null; }

  function connect(cfg, demoData) { return openSession('xcp', cfg, demoData); }

  function disconnect() {
    var client = S.client || S.uds, owner = S.owner;
    if (!client) return S.closing;
    S.client = S.uds = S.owner = null;
    S.cfg = null; S.connected = false; S.daqNames = [];
    var closing = (async function () {
      try { await client.disconnect(); }
      finally { if (owner) await manager('stop', { owner: owner }); }
    })();
    S.closing = closing.catch(function () {});
    emit();
    return closing;
  }

  function validate(c, compu) {
    if (c.unsupportedAccess || !/^(BOOLEAN|[US](BYTE|WORD|LONG)|FLOAT32_(IEEE|TASKING)|FLOAT64_IEEE)$/.test(c.dt))
      throw new Error('不支持此布局或数据类型');
    if (c.cm && c.cm !== 'NO_COMPU_METHOD' && !compu) throw new Error('缺少转换方法');
    if (compu && compu.type !== 'IDENTICAL' && !(compu.type === 'LINEAR' && compu.coeff &&
        compu.coeff[0] !== 0 && compu.coeff.slice(0, 2).length === 2 && compu.coeff.slice(0, 2).every(Number.isFinite)))
      throw new Error('不支持此转换');
  }
  async function readChar(c, compu, le) {
    if (!S.client) throw new Error('未连接');
    validate(c, compu);
    var bytes = await S.client.read(c.a, global.Parsers.DATA_TYPES[c.dt]);
    var raw = global.Parsers.decodeValue(bytes, c.dt, le !== false);
    return { raw: raw, physical: global.Parsers.physical(raw, compu) };
  }

  async function writeBlock(addr, bytes) {
    if (!S.client) throw new Error('未连接');
    await S.client.write(addr, bytes);
  }

  function scalarBytes(c, physical, compu, le) {
    validate(c, compu);
    if (!Number.isFinite(physical)) throw new Error('没有可写的数值');
    var raw = global.Parsers.rawFromPhysical(physical, compu);
    var bytes = global.Parsers.encodeValue(raw, c.dt, le !== false);
    var encoded = global.Parsers.decodeValue(bytes, c.dt, le !== false);
    var expected = c.dt.startsWith('FLOAT') ? (bytes.length === 4 ? Math.fround(raw) : raw) : Math.round(raw);
    if (!Number.isFinite(encoded) || encoded !== expected || (c.dt === 'BOOLEAN' && encoded > 1))
      throw new Error('数值超出存储类型范围');
    return bytes;
  }

  async function writeChar(c, physical, compu, le) {
    await writeBlock(c.a, scalarBytes(c, physical, compu, le));
  }

  function readRaw(addr, size, dt) {
    if (!S.client) return Promise.reject(new Error('未连接'));
    return S.client.read(addr, size).then(function (b) { return global.XCP.decode(b, dt); });
  }

  function startDaq(names, onData, meta, onError) {
    if (!S.client) return Promise.reject(new Error('未连接'));
    try { names.forEach(function (name) { validate(meta[name], meta[name].compu); }); }
    catch (err) { return Promise.reject(err); }
    S.client.onPollError = onError;
    S.daqNames = names.slice();
    return S.client.startDaq(names, onData, meta);
  }

  function stopDaq() {
    if (S.client) S.client.stopDaq();
    S.daqNames = [];
  }

  global.Live = {
    connect: connect, disconnect: disconnect,
    connectUds: connectUds, udsRead: udsRead, udsWrite: udsWrite,
    udsRoutine: udsRoutine, udsTesterPresent: udsTesterPresent, udsDids: udsDids, udsFlash: udsFlash,
    protocol: protocol,
    readChar: readChar, writeChar: writeChar, readRaw: readRaw, writeBlock: writeBlock, scalarBytes: scalarBytes, validate: validate,
    startDaq: startDaq, stopDaq: stopDaq,
    isConnected: function () { return S.connected; },
    config: function () { return S.cfg; },
    onState: function (fn) { S.onState = fn; }
  };
})(window);
