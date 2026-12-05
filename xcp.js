/* xcp.js — XCP-on-CAN protocol subset + in-browser demo slave.
   Transport abstraction lets the same client talk to a local memory slave
   (demo) or to the Python PCAN bridge (WebSocket) without changing call sites. */
(function (global) {
  'use strict';

  var CMD = {
    CONNECT: 0xFF, DISCONNECT: 0xFE, GET_STATUS: 0xFD,
    SET_MTA: 0xF6, UPLOAD: 0xF5, SHORT_UPLOAD: 0xF4,
    DOWNLOAD: 0xF0, SHORT_DOWNLOAD: 0xED,
    GET_ID: 0xFA,
    FREE_DAQ: 0xD6, ALLOC_DAQ: 0xD5, ALLOC_ODT: 0xD4, ALLOC_ODT_ENTRY: 0xD3,
    SET_DAQ_PTR: 0xE2, WRITE_DAQ: 0xE1, SET_DAQ_LIST_MODE: 0xE0,
    START_STOP_DAQ_LIST: 0xDE, START_STOP_SYNCH: 0xDD
  };
  var PID = 0xFF;

  /* ---------- frame helpers ---------- */
  function u32(n) { return [n >>> 24 & 0xff, n >>> 16 & 0xff, n >>> 8 & 0xff, n & 0xff]; }
  function be32(b, i) { return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0; }
  function hexs(bytes) {
    return Array.prototype.map.call(bytes, function (b) {
      return (b < 16 ? '0' : '') + b.toString(16).toUpperCase();
    }).join(' ');
  }

  /* ---------- demo slave: flat memory keyed by address ---------- */
  function DemoSensor(addr, size, seed) {
    this.addr = addr; this.size = size; this.seed = seed >>> 0;
    this.base = (seed % 180) + 20;
    this.amp = 20 + (seed % 40);
    this.freq = 0.6 + (seed % 9) * 0.13;
    this.phase = (seed % 100) / 16;
  }
  DemoSensor.prototype.value = function (t) {
    return this.base + this.amp * Math.sin(t * this.freq * 2 * Math.PI + this.phase);
  };

  function DemoSlave(opts) {
    this.mem = {};          // address -> byte value
    this.sensors = [];      // address -> DemoSensor (measurements)
    this.byAddr = {};       // address -> sensor record (fast lookup)
    this.daq = [];          // subscribed signals
    this.t0 = performance.now();
    this.connected = false;
    this.sessionStatus = 0;
    this._seed(opts || {});
  }
  DemoSlave.prototype._seed = function (opts) {
    var self = this;
    (opts.measurements || []).forEach(function (m) {
      if (!m.a) return;
      var size = ({ UBYTE: 1, SBYTE: 1, UWORD: 2, SWORD: 2, ULONG: 4, SLONG: 4,
        FLOAT32_IEEE: 4, FLOAT64_IEEE: 8 })[m.dt] || 1;
      var s = new DemoSensor(m.a, size, (m.n || '').length * 7919 + m.a);
      var rec = { addr: m.a, size: size, sensor: s, name: m.n, dt: m.dt };
      self.sensors.push(rec);
      self.byAddr[m.a] = rec;
    });
    (opts.characteristics || []).forEach(function (c) {
      if (!c.a) return;
      var size = c.s || 1;
      var v = (c.p != null ? c.p : 0);
      self._store(c.a, size, v, c.dt);
    });
  };
  DemoSlave.prototype._store = function (addr, size, value, dt) {
    var bytes = new Uint8Array(size), dv = new DataView(bytes.buffer);
    var le = true;   // MSB_LAST
    switch (dt) {
      case 'FLOAT64_IEEE': dv.setFloat64(0, value, le); break;
      case 'FLOAT32_IEEE': case 'FLOAT32_TASKING': dv.setFloat32(0, value, le); break;
      case 'UBYTE': case 'BOOLEAN': dv.setUint8(0, Math.round(value) & 0xff); break;
      case 'SBYTE': dv.setInt8(0, Math.round(value)); break;
      case 'UWORD': dv.setUint16(0, Math.round(value), le); break;
      case 'SWORD': dv.setInt16(0, Math.round(value), le); break;
      case 'ULONG': dv.setUint32(0, Math.round(value), le); break;
      case 'SLONG': dv.setInt32(0, Math.round(value), le); break;
      default: dv.setUint8(0, Math.round(value) & 0xff);
    }
    for (var i = 0; i < size; i++) this.mem[addr + i] = bytes[i];
  };
  DemoSlave.prototype._touch = function (addr) {
    var s = this.byAddr[addr];
    if (s) {
      var t = (performance.now() - this.t0) / 1000;
      this._store(s.addr, s.size, s.sensor.value(t), s.dt);
    }
  };
  DemoSlave.prototype.read = function (addr, size) {
    this._touch(addr);
    var out = new Uint8Array(size);
    for (var i = 0; i < size; i++) out[i] = this.mem[addr + i] || 0;
    return out;
  };
  DemoSlave.prototype.write = function (addr, bytes) {
    for (var i = 0; i < bytes.length; i++) this.mem[addr + i] = bytes[i];
  };
  DemoSlave.prototype.handle = function (req) {
    var cmd = req[0], res;
    switch (cmd) {
      case CMD.CONNECT:
        this.connected = true;
        res = [PID, CMD.CONNECT, 0xC0, 0x00, 8, 8, 1, 0x30];  // resource, comm mode, max cto/dto, proto
        break;
      case CMD.DISCONNECT:
        this.connected = false; this.sessionStatus = 0;
        res = [PID, CMD.DISCONNECT];
        break;
      case CMD.GET_STATUS:
        res = [PID, CMD.GET_STATUS, this.sessionStatus];
        break;
      case CMD.SET_MTA:
        this.mta = be32(req, 4); this.mtaExt = req[3];   // addr at bytes 4..7
        res = [PID, CMD.SET_MTA];
        break;
      case CMD.UPLOAD:
        var cnt = req[1], data = this.read(this.mta || 0, cnt);
        this.mta = (this.mta || 0) + cnt;
        res = [PID, CMD.UPLOAD].concat(Array.prototype.slice.call(data));
        break;
      case CMD.SHORT_UPLOAD:
        var n = req[1], addr = be32(req, 4), d2 = this.read(addr, n);
        res = [PID, CMD.SHORT_UPLOAD].concat(Array.prototype.slice.call(d2));
        break;
      case CMD.DOWNLOAD:
        var dl = req[1], payload = req.slice(2, 2 + dl);
        this.write(this.mta || 0, payload);
        this.mta = (this.mta || 0) + dl;
        res = [PID, CMD.DOWNLOAD];
        break;
      case CMD.SHORT_DOWNLOAD:
        // [cmd][size][rsv][rsv][addr 4][data…] → payload starts at index 8
        var sn = req[1], sadr = be32(req, 4);
        this.write(sadr, req.slice(8, 8 + sn));
        res = [PID, CMD.SHORT_DOWNLOAD];
        break;
      case CMD.GET_ID:
        var id = 'DEMO-XCP-SLAVE';
        res = [PID, CMD.GET_ID, 0].concat(Array.prototype.slice.call(new TextEncoder().encode(id)));
        break;
      default:
        res = [PID, 0xFE];   // ERR_CMD_UNKNOWN-ish
    }
    return Uint8Array.from(res);
  };
  DemoSlave.prototype.daqTick = function (names) {
    var out = {}, t = (performance.now() - this.t0) / 1000;
    for (var i = 0; i < names.length; i++) {
      var n = names[i], found = null;
      for (var k = 0; k < this.sensors.length; k++) if (this.sensors[k].name === n) { found = this.sensors[k]; break; }
      if (!found) continue;
      var v = found.sensor.value(t);
      out[n] = this._pack(v, found.dt, found.size);
    }
    return out;
  };
  DemoSlave.prototype._pack = function (value, dt, size) {
    var bytes = new Uint8Array(size), dv = new DataView(bytes.buffer);
    switch (dt) {
      case 'FLOAT64_IEEE': dv.setFloat64(0, value, true); break;
      case 'FLOAT32_IEEE': case 'FLOAT32_TASKING': dv.setFloat32(0, value, true); break;
      case 'SBYTE': dv.setInt8(0, Math.round(value)); break;
      case 'SWORD': dv.setInt16(0, Math.round(value), true); break;
      case 'SLONG': dv.setInt32(0, Math.round(value), true); break;
      case 'UWORD': dv.setUint16(0, Math.round(value), true); break;
      case 'ULONG': dv.setUint32(0, Math.round(value), true); break;
      default: dv.setUint8(0, Math.round(value) & 0xff);
    }
    return bytes;
  };

  /* ---------- transports ---------- */
  function DemoTransport(opts) {
    this.slave = new DemoSlave(opts || {});
    this.latency = 4;
  }
  DemoTransport.prototype.send = function (bytes) {
    var self = this;
    return new Promise(function (res) {
      setTimeout(function () { res(self.slave.handle(Array.prototype.slice.call(bytes))); }, self.latency);
    });
  };

  function WsTransport(url) {
    this.url = url; this.ws = null; this.pending = {}; this.seq = 0;
    this.onDaq = null;
  }
  WsTransport.prototype.open = function () {
    var self = this;
    return new Promise(function (res, rej) {
      try { self.ws = new WebSocket(self.url); }
      catch (e) { rej(e); return; }
      self.ws.binaryType = 'arraybuffer';
      self.ws.onopen = function () { res(); };
      self.ws.onerror = function () { rej(new Error('桥接连接失败：' + self.url)); };
      self.ws.onmessage = function (ev) {
        var raw = new Uint8Array(ev.data);
        // DAQ frames are pushed as JSON strings by the bridge
        if (typeof ev.data === 'string') {
          try { var msg = JSON.parse(ev.data); if (msg.daq && self.onDaq) self.onDaq(msg.daq); } catch (e) {}
          return;
        }
        var rec = self.pending[raw[0]];
        if (rec) { delete self.pending[raw[0]]; rec(Uint8Array.from(raw.slice(1))); }
      };
    });
  };
  WsTransport.prototype.send = function (bytes) {
    var self = this;
    return new Promise(function (res, rej) {
      if (!self.ws || self.ws.readyState !== 1) { rej(new Error('桥接未连接')); return; }
      var seq = (self.seq = (self.seq + 1) & 0xff);
      self.pending[seq] = res;
      var frame = new Uint8Array(bytes.length + 1);
      frame[0] = seq; frame.set(bytes, 1);
      self.ws.send(frame);
      setTimeout(function () {
        if (self.pending[seq]) { delete self.pending[seq]; rej(new Error('XCP 超时')); }
      }, 1500);
    });
  };
  WsTransport.prototype.sendJson = function (obj) {
    if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(obj)); return true; }
    return false;
  };
  WsTransport.prototype.close = function () { if (this.ws) this.ws.close(); };

  /* ---------- client ---------- */
  function XcpClient() {
    this.transport = null; this.connected = false; this.log = [];
  }
  XcpClient.prototype.connect = function (cfg, demoData) {
    var self = this;
    if (cfg.iface === 'demo') self.transport = new DemoTransport(demoData || {});
    else self.transport = new WsTransport(cfg.wsUrl || 'ws://127.0.0.1:8770/xcp');
    var openP = self.transport.open ? self.transport.open() : Promise.resolve();
    return openP.then(function () {
      return self.transport.send([CMD.CONNECT, 0x00]);
    }).then(function (res) {
      self.connected = res[1] === CMD.CONNECT;
      if (!self.connected) throw new Error('CONNECT 被拒绝');
      self.log.push({ dir: 'TX', cmd: 'CONNECT', bytes: 'FF 00' });
      return { protocol: res[6] || 1, maxCto: res[4], maxDto: res[5] };
    });
  };
  XcpClient.prototype.disconnect = function () {
    var self = this;
    if (!self.transport) return Promise.resolve();
    return self.transport.send([CMD.DISCONNECT]).catch(function () {}).then(function () {
      self.connected = false;
      if (self.transport.close) self.transport.close();
      self.transport = null;
    });
  };
  XcpClient.prototype.read = function (addr, size) {
    var self = this;
    // SHORT_UPLOAD covers ≤ 7 bytes in one CTO; chunk larger reads
    var out = new Uint8Array(size), off = 0;
    function step() {
      if (off >= size) return Promise.resolve(out);
      var n = Math.min(7, size - off);
      return self.transport.send([CMD.SHORT_UPLOAD, n, 0, 0].concat(u32(addr + off)))
        .then(function (res) {
          if (res[1] !== CMD.SHORT_UPLOAD) throw new Error('SHORT_UPLOAD 失败 0x' + res[1].toString(16));
          out.set(res.slice(2, 2 + n), off);
          off += n;
          return step();
        });
    }
    return step();
  };
  XcpClient.prototype.write = function (addr, bytes) {
    var self = this;
    var arr = Uint8Array.from(bytes), off = 0;
    function step() {
      if (off >= arr.length) return Promise.resolve();
      // SHORT_DOWNLOAD: cmd,size,rsv,rsv,addr(4),data(≤1) — use SET_MTA+DOWNLOAD for multi-byte
      var rest = arr.length - off;
      if (rest <= 1) {
        return self.transport.send([CMD.SHORT_DOWNLOAD, rest, 0, 0].concat(u32(addr + off)).concat([arr[off]]))
          .then(function (res) {
            if (res[1] !== CMD.SHORT_DOWNLOAD) throw new Error('SHORT_DOWNLOAD 失败');
            off += rest;
          });
      }
      var n = Math.min(7, rest);
      return self.transport.send([CMD.SET_MTA, 0, 0, 0].concat(u32(addr + off)))
        .then(function () {
          return self.transport.send([CMD.DOWNLOAD, n].concat(Array.prototype.slice.call(arr.slice(off, off + n))));
        })
        .then(function (res) {
          if (res[1] !== CMD.DOWNLOAD) throw new Error('DOWNLOAD 失败');
          off += n;
          return step();
        });
    }
    return step();
  };
  XcpClient.prototype.getStatus = function () {
    return this.transport.send([CMD.GET_STATUS]).then(function (r) { return r[2]; });
  };
  /* meta: { name: { a: address, size: bytes, dt: 'UBYTE'|'FLOAT32_IEEE'|... } } */
  XcpClient.prototype.startDaq = function (names, onData, meta) {
    var self = this;
    if (self.transport instanceof DemoTransport) {
      self._daqTimer = setInterval(function () {
        var raw = self.transport.slave.daqTick(names);
        var out = {};
        Object.keys(raw).forEach(function (n) {
          var s = self.transport.slave.sensors.filter(function (x) { return x.name === n; })[0];
          out[n] = decode(raw[n], s.dt);
        });
        onData(out);
      }, 50);
      return Promise.resolve();
    }
    // 真实桥：订阅信号，桥按 period_ms 用 SHORT_UPLOAD 轮询后推 JSON 快照
    var signals = names.map(function (n) {
      var m = (meta && meta[n]) || {};
      return { name: n, address: m.a || 0, size: m.size || 1 };
    }).filter(function (x) { return x.address > 0; });
    if (!signals.length) {
      return Promise.reject(new Error('所选信号没有 ECU 地址，无法在线采集（请导入带地址的 A2L）'));
    }
    self.transport.onDaq = function (snap) {
      var out = {};
      Object.keys(snap).forEach(function (n) {
        var m = (meta && meta[n]) || {};
        var arr = snap[n];
        if (!arr || !arr.length) return;
        out[n] = decode(Uint8Array.from(arr), m.dt);
      });
      if (Object.keys(out).length) onData(out);
    };
    if (!self.transport.sendJson({ type: 'daq_subscribe', signals: signals, period_ms: 50 })) {
      return Promise.reject(new Error('桥接未连接'));
    }
    return Promise.resolve();
  };
  XcpClient.prototype.stopDaq = function () {
    if (this._daqTimer) { clearInterval(this._daqTimer); this._daqTimer = null; }
    if (this.transport && this.transport.sendJson) {
      this.transport.onDaq = null;
      this.transport.sendJson({ type: 'daq_unsubscribe' });
    }
    if (this.transport && this.transport.send) {
      this.transport.send([CMD.START_STOP_SYNCH, 0x00, 0x00]).catch(function () {});
    }
  };

  function decode(bytes, dt) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    switch (dt) {
      case 'FLOAT64_IEEE': return dv.getFloat64(0, true);
      case 'FLOAT32_IEEE': case 'FLOAT32_TASKING': return dv.getFloat32(0, true);
      case 'SBYTE': return dv.getInt8(0);
      case 'SWORD': return dv.getInt16(0, true);
      case 'SLONG': return dv.getInt32(0, true);
      case 'UWORD': return dv.getUint16(0, true);
      case 'ULONG': return dv.getUint32(0, true);
      default: return dv.getUint8(0);
    }
  }

  global.XCP = {
    CMD: CMD, XcpClient: XcpClient, DemoSlave: DemoSensor, hexs: hexs, decode: decode
  };
})(window);
