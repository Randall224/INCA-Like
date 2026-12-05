/* live.js — online session layer.
   Wraps XCP client so the UI can switch between the in-browser demo slave and
   the Python PCAN bridge without changing call sites. */
(function (global) {
  'use strict';

  var S = {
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
  function ensureBridge(cfg) {
    return fetch('/api/bridge/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: cfg.channel, baud: cfg.baud,
        master: '0x' + cfg.master.toString(16),
        slave: '0x' + cfg.slave.toString(16)
      })
    }).then(function (r) {
      if (!r.ok) throw new Error('本地管理器未运行：请用 python bridge/manager.py 启动页面');
      return r.json();
    }).then(function (j) {
      if (!j.ok) throw new Error(j.error || 'PCAN 桥接启动失败');
      // give the bridge a moment to bind its port
      return new Promise(function (res) { setTimeout(res, 600); });
    });
  }

  /* ---------- UDS session (works without any XCP on the target) ---------- */
  function connectUds(cfg) {
    var client = new global.UDS.UdsClient();
    var pre = cfg.iface === 'pcan'
      ? fetch('/api/bridge/start', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'uds', channel: cfg.channel, baud: cfg.baud,
            req: '0x' + cfg.req.toString(16), resp: '0x' + cfg.resp.toString(16) })
        }).then(function (r) {
          if (!r.ok) throw new Error('本地管理器未运行：请用 python bridge/manager.py 启动页面');
          return r.json();
        }).then(function (j) {
          if (!j.ok) throw new Error(j.error || 'UDS 桥接启动失败');
          return new Promise(function (res) { setTimeout(res, 600); });
        })
      : Promise.resolve();
    return pre.then(function () { return client.connect(cfg); })
      .then(function (info) {
        S.uds = client; S.client = null; S.proto = 'uds'; S.connected = true; S.cfg = cfg;
        emit();
        return info;
      }).catch(function (err) {
        S.uds = null; S.connected = false; emit();
        throw err;
      });
  }
  function udsRead(did) { return S.uds ? S.uds.readDid(did) : Promise.reject(new Error('未连接')); }
  function udsWrite(did, bytes) { return S.uds ? S.uds.writeDid(did, bytes) : Promise.reject(new Error('未连接')); }
  function udsRoutine(rid, sub) { return S.uds ? S.uds.routine(rid, sub) : Promise.reject(new Error('未连接')); }
  function udsTesterPresent() { return S.uds ? S.uds.testerPresent() : Promise.resolve(); }
  function udsFlash(addr, bytes, opts) {
    return S.uds ? S.uds.flash(addr, bytes, opts) : Promise.reject(new Error('未连接'));
  }
  function udsDids() { return S.uds ? S.uds.dids() : []; }
  function protocol() { return S.connected ? S.proto : null; }

  function connect(cfg, demoData) {
    var client = new global.XCP.XcpClient();
    var pre = cfg.iface === 'pcan' ? ensureBridge(cfg) : Promise.resolve();
    return pre.then(function () {
      return client.connect(cfg, demoData);
    }).then(function (info) {
      S.client = client; S.uds = null; S.proto = 'xcp'; S.connected = true; S.cfg = cfg;
      emit();
      return info;
    }).catch(function (err) {
      S.client = null; S.connected = false;
      emit();
      throw err;
    });
  }

  function disconnect() {
    if (S.uds) {
      var u = S.uds; S.uds = null; S.connected = false; S.proto = 'xcp'; emit();
      return u.disconnect();
    }
    if (!S.client) { S.connected = false; emit(); return Promise.resolve(); }
    return S.client.disconnect().catch(function () {}).then(function () {
      S.client = null; S.connected = false; S.daqNames = [];
      emit();
    });
  }

  function readChar(c) {
    if (!S.client) return Promise.reject(new Error('未连接'));
    return S.client.read(c.a, c.s || 1).then(function (bytes) {
      return global.XCP.decode(bytes, c.dt);
    });
  }

  function writeBlock(addr, bytes) {
    if (!S.client) return Promise.reject(new Error('未连接'));
    return S.client.write(addr, bytes);
  }

  function writeChar(c, physical) {
    if (!S.client) return Promise.reject(new Error('未连接'));
    var bytes = global.Parsers.encodeValue(physical, c.dt, true);
    return S.client.write(c.a, bytes);
  }

  function readRaw(addr, size, dt) {
    if (!S.client) return Promise.reject(new Error('未连接'));
    return S.client.read(addr, size).then(function (b) { return global.XCP.decode(b, dt); });
  }

  function startDaq(names, onData, meta) {
    if (!S.client) return Promise.reject(new Error('未连接'));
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
    readChar: readChar, writeChar: writeChar, readRaw: readRaw, writeBlock: writeBlock,
    startDaq: startDaq, stopDaq: stopDaq,
    isConnected: function () { return S.connected; },
    config: function () { return S.cfg; },
    onState: function (fn) { S.onState = fn; }
  };
})(window);
