/* uds.js — UDS (ISO 14229) over CAN, with ISO-TP (ISO 15765-2) framing.
   Implements the subset a calibration tool actually needs:
     0x22 ReadDataByIdentifier, 0x2E WriteDataByIdentifier, 0x31 RoutineControl,
     0x3E TesterPresent, 0x10 DiagnosticSessionControl.
   A browser-side demo ECU is included so the whole path can be exercised
   without any hardware or any XCP implementation on the target. */
(function (global) {
  'use strict';

  var SID = { SESSION: 0x10, SECURITY: 0x27, TESTER: 0x3E, READ: 0x22, WRITE: 0x2E, ROUTINE: 0x31,
    DOWNLOAD: 0x34, TRANSFER: 0x36, TRANSFER_EXIT: 0x37, NEG: 0x7F };
  var NRC_TEXT = {
    0x10: '一般拒绝', 0x11: '服务不支持', 0x12: '子功能不支持', 0x13: '长度或格式错误',
    0x22: '条件不满足', 0x31: '请求超出范围', 0x33: '安全访问被拒', 0x72: '编程失败',
    0x35: '密钥数量不足', 0x36: '密钥错误或超时', 0x78: '响应挂起', 0x7F: '当前会话不支持该服务'
  };

  /* ---------- ISO-TP ---------- */
  function isoEncode(payload) {
    // Single frame up to 7 bytes; otherwise FirstFrame + ConsecutiveFrames.
    // Flow control is assumed to be sent by the peer immediately (demo path).
    var frames = [], i, f, n = payload.length;
    if (n <= 7) {
      f = new Array(8).fill(0xCC);
      f[0] = n;                       // SF, length in low nibble
      for (i = 0; i < n; i++) f[1 + i] = payload[i];
      return [f];
    }
    f = new Array(8).fill(0xCC);
    f[0] = 0x10 | ((n >> 8) & 0x0F);  // FF
    f[1] = n & 0xFF;
    for (i = 0; i < 6; i++) f[2 + i] = payload[i];
    frames.push(f);
    var off = 6, sn = 1;
    while (off < n) {
      f = new Array(8).fill(0xCC);
      f[0] = 0x20 | (sn & 0x0F);      // CF with sequence number
      for (i = 0; i < 7 && off < n; i++) f[1 + i] = payload[off++];
      frames.push(f);
      sn = (sn + 1) & 0x0F;
    }
    return frames;
  }
  function isoDecode(frames) {
    // Accepts one SF, or FF followed by CFs. Returns the reassembled payload.
    if (!frames.length) return new Uint8Array(0);
    var f0 = frames[0], type = (f0[0] >> 4) & 0x0F;
    if (type === 0) {
      var len = f0[0] & 0x0F;
      return new Uint8Array(f0.slice(1, 1 + len));
    }
    if (type === 1) {
      var total = ((f0[0] & 0x0F) << 8) | f0[1];
      var out = [];
      for (var k = 2; k < 8; k++) out.push(f0[k]);
      for (var j = 1; j < frames.length; j++) {
        for (var c = 1; c < 8; c++) out.push(frames[j][c]);
      }
      return new Uint8Array(out.slice(0, total));
    }
    return new Uint8Array(f0);
  }

  /* ---------- value helpers ---------- */
  function hex2(b) { return ('0' + (b & 0xFF).toString(16).toUpperCase()).slice(-2); }
  function toHex(bytes) { var s = ''; for (var i = 0; i < bytes.length; i++) s += hex2(bytes[i]); return s; }
  function fromHex(str) {
    var clean = String(str).replace(/[^0-9a-fA-F]/g, '');
    if (clean.length % 2) clean = '0' + clean;
    var out = new Uint8Array(clean.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
    return out;
  }
  function packU16(v) { return [v & 0xFF, (v >> 8) & 0xFF]; }
  function packU32(v) { return [v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF, (v >> 24) & 0xFF]; }
  function unpackU16(b, i) { return (b[i] | (b[i + 1] << 8)) >>> 0; }
  function packF32(v) {
    var dv = new DataView(new ArrayBuffer(4)); dv.setFloat32(0, v, true);
    return [dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)];
  }
  function unpackF32(b, i) {
    var dv = new DataView(new ArrayBuffer(4));
    dv.setUint8(0, b[i]); dv.setUint8(1, b[i + 1]); dv.setUint8(2, b[i + 2]); dv.setUint8(3, b[i + 3]);
    return dv.getFloat32(0, true);
  }
  function asciiToBytes(s) {
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xFF;
    return out;
  }
  function bytesToAscii(b) {
    var s = '';
    for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return s;
  }

  /* ---------- demo ECU ---------- */
  // Neutral demo DIDs: standard identification DIDs plus a few clearly-fake
  // writable / time-varying entries. Nothing here encodes a real project's
  // semantics — replace them with your own list when you connect a real ECU.
  var DID_DEFS = [
    { id: 0xF186, name: '当前诊断会话', type: 'u8', val: 1 },
    { id: 0xF187, name: '零件号', type: 'ascii', val: 'DEMO-PART-001' },
    { id: 0xF188, name: '软件编号', type: 'ascii', val: 'SW-0.0.0-DEMO' },
    { id: 0xF18A, name: '供应商代码', type: 'ascii', val: 'DEMO-SUPPLIER' },
    { id: 0xF18C, name: '序列号', type: 'ascii', val: 'SN0000000000001' },
    { id: 0xF190, name: 'VIN', type: 'ascii', val: 'LGXC0000000000000' },
    { id: 0xF195, name: '软件版本', type: 'ascii', val: 'V1.0.0' },
    { id: 0xF1A0, name: '测试可写量 (u16)', type: 'u16', val: 0, writable: true },
    { id: 0xF1A1, name: '测试可写量 (ascii)', type: 'ascii', val: 'ABC', writable: true },
    { id: 0xF1B0, name: '动态量 A (f32)', type: 'f32', dyn: 'sin' },
    { id: 0xF1B1, name: '动态计数 (u16)', type: 'u16', dyn: 'seq' },
    { id: 0xF1B2, name: '动态量 B (f32)', type: 'f32', dyn: 'cos' }
  ];

  var ROUTINES = {
    0x0203: { name: '测试例程（返回固定状态）', run: function () { return [0x00, 0x01]; } },
    0xFF00: { name: '清除故障记忆', run: function () { return [0x00]; } },
    0xFF10: { name: '擦除标定区（demo 演示）', run: function () { this.erased = true; return [0x00]; } }
  };

  function DemoEcu() {
    this.t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    this.dids = {};
    for (var i = 0; i < DID_DEFS.length; i++) {
      var d = DID_DEFS[i];
      this.dids[d.id] = { def: d, value: d.val != null ? d.val : 0, seq: 0 };
    }
    this.session = 0x01;
    this.seed = null;
    this.securityUnlocked = false;
    this.flash = null;      // in-flight download
    this.flashed = null;    // last committed block {addr, bytes, sum}
    this.flashLog = [];
  }
  function be32(a, i) { return ((a[i] << 24) | (a[i + 1] << 16) | (a[i + 2] << 8) | a[i + 3]) >>> 0; }
  function be32b(v) { return [(v >>> 24) & 0xFF, (v >>> 16) & 0xFF, (v >>> 8) & 0xFF, v & 0xFF]; }
  DemoEcu.prototype._now = function () {
    var now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    return (now - this.t0) / 1000;
  };
  DemoEcu.prototype.read = function (did) {
    var e = this.dids[did];
    if (!e) return null;
    var t = this._now(), d = e.def, bytes;
    switch (d.type) {
      case 'ascii': bytes = asciiToBytes(e.value); break;
      case 'u8': bytes = [e.value & 0xFF]; break;
      // only DIDs declared with a dynamic source are time-varying; a static
      // DID must return what was written (0x2E → 0x22 round-trip).
      case 'u16': bytes = packU16(d.dyn ? Math.round(this.dyn(d, t)) : (e.value & 0xFFFF)); break;
      case 'f32': bytes = packF32(d.dyn ? this.dyn(d, t) : (e.value || 0)); break;
      default: bytes = [0];
    }
    return new Uint8Array(bytes);
  };
  DemoEcu.prototype.dyn = function (d, t) {
    switch (d.dyn) {
      case 'sin': return 100 + 50 * Math.sin(t * 1.7);
      case 'cos': return 50 + 25 * Math.cos(t * 2.3);
      case 'seq': return Math.floor(t * 10);
      case 'circ': return 200 + 20 * Math.sin(t * 0.9) + 5 * Math.sin(t * 11);
      case 'selftest': return 40 + Math.round(8 * Math.abs(Math.sin(t * 3)));
      default: return d.val || 0;
    }
  };
  DemoEcu.prototype.handle = function (req) {
    if (!req || !req.length) return null;
    var sid = req[0];
    if (sid === SID.READ) {
      var did = (req[1] << 8) | req[2];
      var data = this.read(did);
      if (!data) return [SID.NEG, SID.READ, 0x31];
      return [SID.READ + 0x40, req[1], req[2]].concat(Array.prototype.slice.call(data));
    }
    if (sid === SID.WRITE) {
      var wdid = (req[1] << 8) | req[2];
      var e = this.dids[wdid];
      if (!e) return [SID.NEG, SID.WRITE, 0x31];
      if (!e.def.writable) return [SID.NEG, SID.WRITE, 0x33];
      var payload = Array.prototype.slice.call(req, 3);
      if (e.def.type === 'u8') e.value = payload[0] & 0xFF;
      else if (e.def.type === 'u16') e.value = (payload[0] | ((payload[1] || 0) << 8)) & 0xFFFF;
      else if (e.def.type === 'ascii') e.value = bytesToAscii(payload);
      else return [SID.NEG, SID.WRITE, 0x13];
      return [SID.WRITE + 0x40, req[1], req[2]];
    }
    if (sid === SID.ROUTINE) {
      var sub = req[1], rid = (req[2] << 8) | req[3];
      var r = ROUTINES[rid];
      if (!r) return [SID.NEG, SID.ROUTINE, 0x31];
      if (sub === 0x01) return [SID.ROUTINE + 0x40, sub, req[2], req[3]].concat(r.run());
      if (sub === 0x03) return [SID.ROUTINE + 0x40, sub, req[2], req[3], 0x00];
      return [SID.NEG, SID.ROUTINE, 0x12];
    }
    if (sid === SID.SECURITY) {
      var lvl = req[1];
      if (lvl & 1) {  // requestSeed
        this.seed = [0x36, 0x0F, 0x4B, (Math.floor(Math.random() * 256))];
        return [SID.SECURITY + 0x40, lvl].concat(this.seed);
      }
      if (!this.seed) return [SID.NEG, SID.SECURITY, 0x24];
      var k = [req[2] || 0, req[3] || 0, req[4] || 0, req[5] || 0];
      var ok = true;
      for (var q = 0; q < 4; q++) if ((k[q] ^ this.seed[q]) !== [0x1A, 0x2B, 0x3C, 0x4D][q]) ok = false;
      if (!ok) return [SID.NEG, SID.SECURITY, 0x36];
      this.securityUnlocked = true;
      return [SID.SECURITY + 0x40, lvl];
    }
    if (sid === SID.DOWNLOAD) {
      // 0x34: dataFormatId, addressAndLengthFormatId, address(4), size(4)
      var addr = be32(req, 3), size = be32(req, 7);
      if (!size) return [SID.NEG, sid, 0x13];
      this.flash = { addr: addr, size: size, got: 0, seq: 0, bytes: new Uint8Array(size) };
      // maxNumberOfBlockLength = 258 (2 bytes SID/seq + 256 data)
      return [SID.DOWNLOAD + 0x40, 0x20, 0x01, 0x02];
    }
    if (sid === SID.TRANSFER) {
      if (!this.flash) return [SID.NEG, sid, 0x24];
      var seq = req[1], data = Array.prototype.slice.call(req, 2);
      if (seq !== ((this.flash.seq + 1) & 0xFF)) return [SID.NEG, sid, 0x73];
      if (this.flash.got + data.length > this.flash.size) return [SID.NEG, sid, 0x71];
      this.flash.bytes.set(data, this.flash.got);
      this.flash.got += data.length;
      this.flash.seq = seq;
      return [SID.TRANSFER + 0x40, seq];
    }
    if (sid === SID.TRANSFER_EXIT) {
      if (!this.flash) return [SID.NEG, sid, 0x24];
      var f = this.flash, sum = 0;
      for (var q = 0; q < f.got; q++) sum = (sum + f.bytes[q]) % 0x100000000;
      this.flashed = { addr: f.addr, bytes: f.bytes.subarray(0, f.got), sum: sum };
      this.flashLog.push({ addr: f.addr, size: f.got, sum: sum });
      this.flash = null;
      return [SID.TRANSFER_EXIT + 0x40].concat(be32b(sum));
    }
    if (sid === SID.TESTER) return [SID.TESTER + 0x40, req[1] || 0x00];
    if (sid === SID.SESSION) { this.session = req[1]; return [SID.SESSION + 0x40, req[1], 0x00, 0x32, 0x01, 0xF4]; }
    return [SID.NEG, sid, 0x11];
  };
  DemoEcu.prototype.describe = function () {
    var self = this;
    return DID_DEFS.map(function (d) {
      return { id: d.id, name: d.name, type: d.type, writable: !!d.writable };
    });
  };

  /* ---------- client ---------- */
  function UdsClient() { this.ecu = null; this.ws = null; this.pending = null; this.cfg = null; }

  UdsClient.prototype.connect = function (cfg) {
    var self = this;
    self.cfg = cfg;
    if (cfg.iface === 'demo') {
      self.ecu = new DemoEcu();
      return Promise.resolve({ proto: 'UDS', iface: 'demo', reqId: cfg.req, respId: cfg.resp, didCount: DID_DEFS.length });
    }
    return new Promise(function (res, rej) {
      var ws;
      try { ws = new WebSocket(cfg.wsUrl || 'ws://127.0.0.1:8771/uds'); }
      catch (e) { rej(new Error('无法连接 UDS 桥接')); return; }
      var done = false;
      var timer = setTimeout(function () { ws.close(); rej(new Error('UDS 桥接连接超时')); }, 3000);
      function ready() {
        clearTimeout(timer); done = true; self.ws = ws;
        res({ proto: 'UDS', iface: 'pcan', reqId: cfg.req, respId: cfg.resp });
      }
      ws.onopen = function () { if (!cfg.managed) ready(); };
      ws.onerror = function () { clearTimeout(timer); if (!done) rej(new Error('UDS 桥接连接失败')); };
      ws.onmessage = function (ev) {
        var msg;
        try { msg = JSON.parse(ev.data); } catch (e) { return; }
        if (msg.type === 'ready' && cfg.managed && !done) { ready(); return; }
        if (msg.type === 'uds_res' && self.pending) {
          var p = self.pending; self.pending = null; clearTimeout(p.timer);
          if (msg.data) p.resolve(fromHex(msg.data)); else p.reject(new Error(msg.error || 'UDS 无响应'));
        }
      };
      ws.onclose = function () {
        clearTimeout(timer);
        self.ws = null;
        var err = new Error('UDS 桥接已断开');
        if (!done) rej(err);
        if (self.pending) {
          clearTimeout(self.pending.timer); self.pending.reject(err); self.pending = null;
        }
        if (self.onClose) self.onClose();
      };
    });
  };

  UdsClient.prototype._raw = function (req) {
    var self = this;
    if (self.ecu) return Promise.resolve(new Uint8Array(self.ecu.handle(Array.prototype.slice.call(req))));
    if (!self.ws) return Promise.reject(new Error('未连接'));
    return new Promise(function (res, rej) {
      if (self.pending) { rej(new Error('UDS 请求进行中')); return; }
      var pending = self.pending = { resolve: res, reject: rej };
      self.ws.send(JSON.stringify({ type: 'uds', req: toHex(req) }));
      pending.timer = setTimeout(function () {
        if (self.pending === pending) { self.pending = null; self.ws.close(); rej(new Error('UDS 响应超时（期望 0x' + hex2(req[0] + 0x40) + '）')); }
      }, 1500);
    });
  };

  UdsClient.prototype.request = function (req) {
    var self = this, tries = 0;
    function once() {
      return self._raw(req).then(function (res) {
        if (res && res[0] === SID.NEG && (res[2] || 0) === 0x78) {
          // responsePending：ECU 稍后会再发响应；demo 的问答模型下重发同一请求近似等待
          if (++tries > 20) throw new Error('UDS 响应挂起（0x78）等待超时');
          return once();
        }
        if (res && res[0] === SID.NEG) {
          var nrc = res[2] || 0;
          throw new Error('UDS 否定响应：' + (NRC_TEXT[nrc] || ('NRC 0x' + hex2(nrc))));
        }
        return res;
      });
    }
    return once();
  };
  UdsClient.prototype.readDid = function (did) {
    return this.request([SID.READ, (did >> 8) & 0xFF, did & 0xFF]).then(function (res) {
      return res.slice(3);   // strip 0x62 + DID
    });
  };
  UdsClient.prototype.writeDid = function (did, bytes) {
    var req = [SID.WRITE, (did >> 8) & 0xFF, did & 0xFF].concat(Array.prototype.slice.call(bytes));
    return this.request(req).then(function (res) { return res.slice(3); });
  };
  UdsClient.prototype.routine = function (rid, sub) {
    return this.request([SID.ROUTINE, sub == null ? 0x01 : sub, (rid >> 8) & 0xFF, rid & 0xFF]);
  };
  UdsClient.prototype.testerPresent = function () { return this.request([SID.TESTER, 0x00]); };

  /* Flash a contiguous block, ISO 14229 style:
     (1) 0x10 programming session (default on, pass session:0 to skip)
     (2) optional 0x27 security access  opts.security = { level, keyFn(seed)->bytes }
     (3) optional 0x31 erase routine    opts.eraseRid (e.g. 0xFF10)
     (4) 0x34 → repeated 0x36 → 0x37
     blockSize defaults to 256 bytes (must fit a single ISO-TP burst). */
  UdsClient.prototype.flash = function (addr, bytes, opts) {
    var self = this;
    opts = opts || {};
    var block = opts.blockSize || 256;
    var onProgress = opts.onProgress || function () {};
    var pre = Promise.resolve();
    var session = opts.session === undefined ? 0x02 : opts.session;
    if (session) {
      pre = pre.then(function () { return self.request([SID.SESSION, session]); });
    }
    if (opts.security && opts.security.keyFn) {
      var lvl = opts.security.level || 1;
      pre = pre.then(function () {
        return self.request([SID.SECURITY, lvl]).then(function (res) {
          var seed = res.slice(2);
          var key = opts.security.keyFn(seed);
          if (!key || !key.length) throw new Error('安全访问：keyFn 未返回密钥');
          return self.request([SID.SECURITY, lvl + 1].concat(Array.prototype.slice.call(key)));
        });
      });
    }
    if (opts.eraseRid != null) {
      pre = pre.then(function () {
        return self.request([SID.ROUTINE, 0x01, (opts.eraseRid >> 8) & 0xFF, opts.eraseRid & 0xFF]);
      });
    }
    return pre.then(function () {
      return self.request([SID.DOWNLOAD, 0x00, 0x44].concat(be32b(addr), be32b(bytes.length)))
      .then(function (res) {
        var maxBlock = 256;
        if (res && res.length >= 4) maxBlock = ((res[2] << 8) | res[3]) - 2 || 256;
        block = Math.min(block, Math.max(16, maxBlock));
        var off = 0, seq = 1;
        function step() {
          if (off >= bytes.length) return Promise.resolve();
          var chunk = Array.prototype.slice.call(bytes.subarray(off, Math.min(off + block, bytes.length)));
          return self.request([SID.TRANSFER, seq & 0xFF].concat(chunk)).then(function () {
            off += chunk.length;
            onProgress(off, bytes.length);
            seq = (seq + 1) & 0xFF;
            return step();
          });
        }
        return step();
      })
        .then(function () { return self.request([SID.TRANSFER_EXIT]); });
    });
  };
  UdsClient.prototype.disconnect = function () {
    if (this.ws) { try { this.ws.close(); } catch (e) {} }
    this.ws = null; this.ecu = null;
    return Promise.resolve();
  };
  UdsClient.prototype.dids = function () {
    return this.ecu ? this.ecu.describe() : [];
  };

  function decodeDid(bytes, type) {
    if (!bytes || !bytes.length) return '—';
    if (type === 'ascii') return bytesToAscii(bytes);
    if (type === 'u8') return String(bytes[0]);
    if (type === 'u16') return String(unpackU16(bytes, 0));
    if (type === 'f32') return unpackF32(bytes, 0).toFixed(2);
    if (bytes.length === 4) return String(unpackF32(bytes, 0).toFixed(2));
    return toHex(bytes);
  }

  /* demo seed/key: key = seed XOR 1A 2B 3C 4D (matches DemoEcu) */
  function demoKey(seed) {
    var K = [0x1A, 0x2B, 0x3C, 0x4D];
    return [seed[0] ^ K[0], seed[1] ^ K[1], seed[2] ^ K[2], seed[3] ^ K[3]];
  }

  global.UDS = {
    SID: SID, NRC_TEXT: NRC_TEXT, demoKey: demoKey,
    UdsClient: UdsClient, DemoEcu: DemoEcu,
    isoEncode: isoEncode, isoDecode: isoDecode, be32: be32, be32b: be32b,
    toHex: toHex, fromHex: fromHex, hex2: hex2,
    packU16: packU16, unpackU16: unpackU16, packF32: packF32, unpackF32: unpackF32,
    asciiToBytes: asciiToBytes, bytesToAscii: bytesToAscii,
    decodeDid: decodeDid, DID_DEFS: DID_DEFS, ROUTINES: ROUTINES
  };
})(typeof window !== 'undefined' ? window : globalThis);
