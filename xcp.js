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
    this.littleEndian = !opts || opts.littleEndian !== false;
    this._seed(opts || {});
  }
  DemoSlave.prototype._seed = function (opts) {
    var self = this;
    (opts.measurements || []).forEach(function (m) {
      if (!m.a) return;
      var size = ({ UBYTE: 1, SBYTE: 1, UWORD: 2, SWORD: 2, ULONG: 4, SLONG: 4,
        FLOAT32_IEEE: 4, FLOAT64_IEEE: 8 })[m.dt] || 1;
      var s = new DemoSensor(m.a, size, (m.n || '').length * 7919 + m.a);
      var rec = { addr: m.a, size: size, sensor: s, name: m.n, dt: m.dt, byteOrder: m.byteOrder };
      self.sensors.push(rec);
      self.byAddr[m.a] = rec;
    });
    (opts.characteristics || []).forEach(function (c) {
      if (!c.a) return;
      var size = c.s || 1;
      var v = c.r == null ? 0 : c.r;
      self._store(c.a, size, v, c.dt, c.byteOrder);
    });
    if (opts.reference) opts.reference.segments.forEach(function (segment) {
      self.write(segment.start, segment.bytes);
    });
  };
  DemoSlave.prototype._store = function (addr, size, value, dt, order) {
    var bytes = new Uint8Array(size), dv = new DataView(bytes.buffer);
    var le = order ? order === 'MSB_LAST' : this.littleEndian;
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
      this._store(s.addr, s.size, s.sensor.value(t), s.dt, s.byteOrder);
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
        res = [PID, 1, 1, 8, 0, 8, 0x10, 0x10];  // resource, comm mode, max cto/dto, proto
        break;
      case CMD.DISCONNECT:
        this.connected = false; this.sessionStatus = 0;
        res = [PID];
        break;
      case CMD.GET_STATUS:
        res = [PID, this.sessionStatus, 0, 0, 0, 0];
        break;
      case CMD.SET_MTA:
        this.mta = be32(req, 4); this.mtaExt = req[3];   // addr at bytes 4..7
        res = [PID];
        break;
      case CMD.UPLOAD:
        var cnt = req[1], data = this.read(this.mta || 0, cnt);
        this.mta = (this.mta || 0) + cnt;
        res = [PID].concat(Array.prototype.slice.call(data));
        break;
      case CMD.SHORT_UPLOAD:
        var n = req[1], addr = be32(req, 4), d2 = this.read(addr, n);
        res = [PID].concat(Array.prototype.slice.call(d2));
        break;
      case CMD.DOWNLOAD:
        var dl = req[1], payload = req.slice(2, 2 + dl);
        this.write(this.mta || 0, payload);
        this.mta = (this.mta || 0) + dl;
        res = [PID];
        break;
      case CMD.SHORT_DOWNLOAD:
        // [cmd][size][rsv][rsv][addr 4][data…] → payload starts at index 8
        var sn = req[1], sadr = be32(req, 4);
        this.write(sadr, req.slice(8, 8 + sn));
        res = [PID];
        break;
      case CMD.GET_ID:
        var id = 'DEMO-XCP-SLAVE';
        res = [PID, CMD.GET_ID, 0].concat(Array.prototype.slice.call(new TextEncoder().encode(id)));
        break;
      default:
        res = [0xFE, 0x20];   // ERR_CMD_UNKNOWN-ish
    }
    return Uint8Array.from(res);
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
  }
  WsTransport.prototype.open = function () {
    var self = this;
    return new Promise(function (res, rej) {
      try { self.ws = new WebSocket(self.url); }
      catch (e) { rej(e); return; }
      self.ws.binaryType = 'arraybuffer';
      var opening = setTimeout(function () { self.close(); rej(new Error('桥接连接超时')); }, 3000);
      self.ws.onopen = function () { clearTimeout(opening); res(); };
      self.ws.onerror = function () { clearTimeout(opening); rej(new Error('桥接连接失败：' + self.url)); };
      self.ws.onclose = function () {
        clearTimeout(opening);
        var error = new Error('桥接已断开');
        rej(error);
        Object.values(self.pending).forEach(function (rec) {
          clearTimeout(rec.timer); rec.reject(error);
        });
        self.pending = {};
        if (self.onClose) self.onClose();
      };
      self.ws.onmessage = function (ev) {
        var raw = new Uint8Array(ev.data);
        var rec = self.pending[raw[0]];
        if (rec) { delete self.pending[raw[0]]; clearTimeout(rec.timer); rec.resolve(raw.slice(1)); }
      };
    });
  };
  WsTransport.prototype.send = function (bytes) {
    var self = this;
    return new Promise(function (res, rej) {
      if (!self.ws || self.ws.readyState !== 1) { rej(new Error('桥接未连接')); return; }
      var seq = (self.seq = (self.seq + 1) & 0xff);
      var rec = self.pending[seq] = { resolve: res, reject: rej };
      var frame = new Uint8Array(bytes.length + 1);
      frame[0] = seq; frame.set(bytes, 1);
      self.ws.send(frame);
      rec.timer = setTimeout(function () {
        if (self.pending[seq] === rec) { delete self.pending[seq]; self.close(); rej(new Error('XCP 超时，需重新连接')); }
      }, 1500);
    });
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
      if (res[0] !== PID || res.length < 8) throw new Error('CONNECT 响应无效');
      if ((res[2] & 6) || res[3] !== 8) throw new Error('仅支持经典 CAN、字节寻址和 8 字节 CTO');
      self.littleEndian = !(res[2] & 1);
      self.calibration = !!(res[1] & 1);
      self.connected = true;
      self.queue = Promise.resolve();
      self.transport.onClose = function () {
        self.connected = false;
        self.stopDaq();
        if (self.onClose) self.onClose();
      };
      return { protocol: res[6] >> 4, maxCto: res[3],
        maxDto: self.littleEndian ? res[4] + res[5] * 256 : res[4] * 256 + res[5] };
    }).catch(function (err) {
      if (self.transport.close) self.transport.close();
      throw err;
    });
  };

  // Serialize complete operations: another command must never change the MTA
  // between SET_MTA and DOWNLOAD.
  XcpClient.prototype.run = function (operation) {
    var self = this;
    if (!self.connected) return Promise.reject(new Error('未连接'));
    var result = self.queue.then(function () {
      if (!self.connected) throw new Error('未连接');
      return operation();
    });
    self.queue = result.catch(function () {});
    return result;
  };
  XcpClient.prototype.request = async function (cmd, minimum) {
    if (cmd[0] !== CMD.DISCONNECT && !this.connected) throw new Error('连接已断开');
    var res = await this.transport.send(cmd);
    if (res[0] !== PID) throw new Error('XCP 命令失败：' + hexs(res));
    if (res.length < minimum) throw new Error('XCP 响应过短');
    return res;
  };
  XcpClient.prototype.disconnect = async function () {
    this.stopDaq();
    this.connected = false;
    await this.queue;
    try { if (this.transport) await this.request([CMD.DISCONNECT], 1); }
    finally { if (this.transport && this.transport.close) this.transport.close(); }
  };
  function addressBytes(client, addr, length) {
    if (!Number.isSafeInteger(addr) || addr < 0 || !Number.isSafeInteger(length) ||
        length < 1 || addr + length > 0x100000000) throw new Error('地址或长度无效');
    var bytes = u32(addr);
    return client.littleEndian ? bytes.reverse() : bytes;
  }
  XcpClient.prototype.read = function (addr, size, active) {
    var self = this;
    return self.run(async function () {
      if (active && !active()) return null;
      addressBytes(self, addr, size);
      var out = new Uint8Array(size);
      for (var off = 0; off < size; off += 7) {
        var n = Math.min(7, size - off);
        var res = await self.request([CMD.SHORT_UPLOAD, n, 0, 0].concat(addressBytes(self, addr + off, n)), 1 + n);
        out.set(res.slice(1, 1 + n), off);
      }
      return out;
    });
  };
  XcpClient.prototype.write = function (addr, bytes) {
    var self = this, arr = Uint8Array.from(bytes);
    return self.run(async function () {
      if (!self.calibration) throw new Error('从站未声明标定资源');
      await self.request([CMD.SET_MTA, 0, 0, 0].concat(addressBytes(self, addr, arr.length)), 1);
      for (var off = 0; off < arr.length; off += 6) {
        var chunk = Array.from(arr.slice(off, off + 6));
        await self.request([CMD.DOWNLOAD, chunk.length].concat(chunk), 1);
      }
    });
  };
  XcpClient.prototype.getStatus = function () {
    var self = this;
    return self.run(async function () { return (await self.request([CMD.GET_STATUS], 2))[1]; });
  };

  // Read-service polling. Each sample is timestamped at host reception.
  XcpClient.prototype.startDaq = async function (names, onData, meta) {
    this.stopDaq();
    var self = this, token = this.pollToken, start = performance.now();
    if (!names.length || names.some(function (name) { return !meta[name] || !meta[name].a; }))
      throw new Error('所选信号缺少 ECU 地址');
    async function cycle() {
      var deadline = performance.now() + 50;
      for (var name of names) {
        if (self.pollToken !== token) return;
        var m = meta[name], bytes = await self.read(m.a, m.size, function () { return self.pollToken === token; });
        if (self.pollToken !== token) return;
        var raw = global.Parsers.decodeValue(bytes, m.dt, m.littleEndian);
        onData({ [name]: global.Parsers.physical(raw, m.compu) }, (performance.now() - start) / 1000);
      }
      if (self.pollToken === token) self._daqTimer = setTimeout(function () {
        cycle().catch(function (err) {
          if (self.pollToken === token && self.onPollError) self.onPollError(err);
        });
      }, Math.max(0, deadline - performance.now()));
    }
    try { await cycle(); } catch (err) { if (self.pollToken === token) throw err; }
  };
  XcpClient.prototype.stopDaq = function () {
    this.pollToken = {};
    clearTimeout(this._daqTimer);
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
