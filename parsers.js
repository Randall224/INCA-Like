/* parsers.js — A2L (ASAP2 1.71) / Intel HEX / Motorola S19 / CSV parsing.
   No dependencies. Exposes window.Parsers. */
(function (global) {
  'use strict';

  var DATA_TYPES = {
    UBYTE: 1, SBYTE: 1, UWORD: 2, SWORD: 2, ULONG: 4, SLONG: 4,
    A_UINT64: 8, A_INT64: 8, FLOAT32_IEEE: 4, FLOAT64_IEEE: 8,
    FLOAT32_TASKING: 4, BOOLEAN: 1
  };
  var LAYOUT_HINT = {
    BOOLEAN: 'UBYTE', FLOAT32: 'FLOAT32_IEEE', FLOAT64: 'FLOAT64_IEEE',
    SBYTE: 'SBYTE', UBYTE: 'UBYTE', ULONG: 'ULONG', UWORD: 'UWORD',
    SLONG: 'SLONG', SWORD: 'SWORD'
  };

  function stripComments(src) {
    // Keep newlines so line numbers remain roughly stable. Strings are preserved.
    var out = '', i = 0, n = src.length, inStr = false;
    while (i < n) {
      var c = src[i];
      if (inStr) {
        out += c;
        if (c === '\\' && i + 1 < n) { out += src[i + 1]; i += 2; continue; }
        if (c === '"') inStr = false;
        i++; continue;
      }
      if (c === '"') { inStr = true; out += c; i++; continue; }
      if (c === '/' && src[i + 1] === '*') {
        var j = src.indexOf('*/', i + 2);
        if (j < 0) break;
        out += src.slice(i, j + 2).replace(/[^\n]/g, ' ');
        i = j + 2; continue;
      }
      if (c === '/' && src[i + 1] === '/') {
        var k = src.indexOf('\n', i + 2);
        if (k < 0) break;
        out += ' '.repeat(k - i) + '\n';
        i = k + 1; continue;
      }
      out += c; i++;
    }
    return out;
  }

  function tokenize(text) {
    // Tokens: quoted strings, /begin, /end, numbers (incl. negative / exponent), identifiers.
    var re = /"([^"\\]*(?:\\.[^"\\]*)*)"|\/begin|\/end|[-+]?(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)|[A-Za-z_][\w.]*/g;
    var out = [], m;
    while ((m = re.exec(text)) !== null) {
      if (m[0] === '/begin') { out.push({ t: 'begin', v: '/begin' }); continue; }
      if (m[0] === '/end') { out.push({ t: 'end', v: '/end' }); continue; }
      if (m[1] !== undefined) { out.push({ t: 'str', v: m[1] }); continue; }
      var v = m[0];
      if (/^[-+]?(0[xX]|\d)/.test(v)) out.push({ t: 'num', v: v, n: num(v) });
      else out.push({ t: 'id', v: v });
    }
    return out;
  }
  function num(v) {
    if (/^0[xX]/i.test(v)) return parseInt(v.slice(2), 16);
    return parseFloat(v);
  }

  /* Extract balanced blocks: /begin <Keyword> ... /end <Keyword> */
  function blocks(tokens, keyword) {
    var res = [], i = 0;
    while (i < tokens.length) {
      if (tokens[i].t === 'begin' && tokens[i + 1] && tokens[i + 1].v.toUpperCase() === keyword) {
        var depth = 1, j = i + 2, body = [];
        while (j < tokens.length && depth > 0) {
          if (tokens[j].t === 'begin') { depth++; body.push(tokens[j]); }
          else if (tokens[j].t === 'end') {
            depth--;
            if (depth === 0) break;
            body.push(tokens[j]);
          } else body.push(tokens[j]);
          j++;
        }
        res.push(body);
        i = j + 1;
      } else i++;
    }
    return res;
  }
  function findKV(body, key) {
    for (var i = 0; i < body.length - 1; i++) {
      if (body[i].v.toUpperCase() === key) return body[i + 1];
    }
    return null;
  }

  function parseA2l(text) {
    var clean = stripComments(text.replace(/^\uFEFF/, ''));
    var tokens = tokenize(clean);
    var res = {
      meta: { project: '', module: '', byteOrder: 'MSB_LAST' },
      compuMethods: {}, recordLayouts: {}, memorySegments: [], axisPts: {},
      characteristics: [], measurements: [], xcp: null,
      warnings: [], placeholderCount: 0,
      // compatibility report: what this parser could not fully understand.
      // A2L files differ between toolchains, so "unknown" is reported, never guessed.
      compat: { unknownTypes: 0, unknownDataTypes: 0, missingLayouts: 0,
        missingCompu: 0, curveMap: 0, axisCount: 0, notes: [] }
    };

    var prj = blocks(tokens, 'PROJECT')[0] || [];
    if (prj.length) res.meta.project = prj[0].v;
    var mod = blocks(tokens, 'MODULE')[0] || [];
    if (mod.length) res.meta.module = mod[0].v;
    var mc = blocks(tokens, 'MOD_COMMON')[0] || [];
    var bo = findKV(mc, 'BYTE_ORDER');
    if (bo) res.meta.byteOrder = bo.v;

    blocks(tokens, 'COMPU_METHOD').forEach(function (b) {
      if (!b.length) return;
      var o = { name: b[0].v, desc: '', type: 'IDENTICAL', fmt: '%1.0', unit: '', coeff: null, tab: null };
      if (b[1] && b[1].t === 'str') o.desc = b[1].v;
      o.type = b[2] ? b[2].v.toUpperCase() : 'UNKNOWN';
      for (var i = 0; i < b.length; i++) {
        if (b[i].v === '%' || (b[i].t === 'str' && /^%/.test(b[i].v))) o.fmt = b[i].v;
        if (b[i].v.toUpperCase() === 'COEFFS' || b[i].v.toUpperCase() === 'COEFFICIENTS') {
          o.coeff = b.slice(i + 1, i + 7).map(function (t) { return t.n; });
        }
        if (b[i].v.toUpperCase() === 'COEFFS_LINEAR') o.coeff = b.slice(i + 1, i + 3).map(function (t) { return t.n; });
        if (b[i].v.toUpperCase() === 'UNIT') o.unit = b[i + 1] ? b[i + 1].v : '';
      }
      res.compuMethods[o.name] = o;
    });

    /* COMPU_TAB (TAB_VERB) — used by enum axis display */
    blocks(tokens, 'COMPU_TAB').forEach(function (b) {
      if (b.length < 4) return;
      var pairs = [], k = 3, count = b[3].n || 0;
      for (var i = 0; i < count && k + 1 < b.length; i++, k += 2) {
        pairs.push({ raw: b[k] ? b[k].n : 0, text: b[k + 1] ? b[k + 1].v : '' });
      }
      res.compuMethods[b[0].v] = { name: b[0].v, type: 'TAB_VERB', pairs: pairs, unit: '' };
    });

    blocks(tokens, 'RECORD_LAYOUT').forEach(function (b) {
      if (!b.length) return;
      var dt = null;
      for (var i = 1; i < b.length && i < 8; i++) {
        var u = b[i].v.toUpperCase();
        if (DATA_TYPES[u]) { dt = u; break; }
      }
      if (!dt) {
        for (var key in LAYOUT_HINT) if (b[0].v.toUpperCase().indexOf(key) >= 0) { dt = LAYOUT_HINT[key]; break; }
      }
      res.recordLayouts[b[0].v] = { name: b[0].v, dataType: dt || 'UBYTE',
        direct: b.length === 6 && b[1].v === 'FNC_VALUES' && b[2].n === 1 && !!DATA_TYPES[b[3].v] && b[5].v === 'DIRECT' };
    });

    blocks(tokens, 'MEMORY_SEGMENT').forEach(function (b) {
      if (b.length < 4) return;
      // ASAP2: Name LongId PRG_TYPE MEMORY_TYPE [ATTRIBUTE] ADDRESS SIZE
      // ATTRIBUTE (INTERN / EXTERN) is optional — skipping it shifted every
      // address by one field (MEARAM length read as 0x70000000).
      var nums = [];
      for (var i = 0; i < b.length; i++) if (b[i].t === 'num') nums.push(b[i]);
      var attr = '';
      for (var k = 2; k < b.length; k++) {
        if (b[k].t === 'id' && (b[k].v === 'INTERN' || b[k].v === 'EXTERN')) { attr = b[k].v; break; }
      }
      res.memorySegments.push({
        name: b[0].v, type: b[2] ? b[2].v : '', location: b[3] ? b[3].v : '', attribute: attr,
        start: nums[0] ? nums[0].n : 0, length: nums[1] ? nums[1].n : 0
      });
    });

    /* --- vendor-tolerant field resolution ---------------------------------
       A2L layouts differ between toolchains (Simulink 25.x inserts extra
       placeholder numbers in MEASUREMENT). Resolve fields by meaning — the
       conversion identifier, the attribute keywords — instead of by fixed
       token index, so a different A2L does not silently shift every value. */
    var CHAR_TYPES = { VALUE: 1, VAL_BLK: 1, CURVE: 1, MAP: 1, ASCII: 1,
      C_VAL_BLK: 1, C_CURVE: 1, C_MAP: 1, VAL_BLK_REF: 1 };
    var ATTR_STOP = {};
    ('ECU_ADDRESS ECU_ADDRESS_EXTENSION SYMBOL_LINK DISPLAY_IDENTIFIER FORMAT BIT_MASK ' +
     'BYTE_ORDER ERROR_MASK DISCRETE LAYOUT PHYS_UNIT READ_ONLY GUARD_RAILS REF_MEMORY_SEGMENT ' +
     'DEPOSIT MATRIX_DIM NUMBER AXIS_DESCR FUNCTION_LIST ANNOTATION IF_DATA VIRTUAL_CHARACTERISTIC ' +
     'MODEL_LINK ADDRESS_TYPE CALIBRATION_METHOD COMPARISON_QUANTITY DEPENDENT_CHARACTERISTIC ' +
     'MAP_LIST STEP_SIZE EXTENDED_LIMITS MAX_REFRESH INPUT_QUANTITY')
      .split(' ').forEach(function (k) { ATTR_STOP[k] = 1; });

    function headerNums(b, fromIdx) {
      // numeric tokens of the value header; stops at the next attribute keyword
      // or at a nested /begin block (AXIS_DESCR, IF_DATA, …)
      var out = [];
      for (var i = Math.max(0, fromIdx); i < b.length; i++) {
        var tk = b[i];
        if (tk.t === 'begin' || tk.t === 'end') break;
        if (tk.t === 'num') { out.push(tk); continue; }
        if (tk.t === 'id' && ATTR_STOP[tk.v.toUpperCase()]) break;
      }
      return out;
    }
    function idxOf(b, table, from) {
      for (var i = from || 0; i < b.length; i++) {
        if (b[i].t === 'id' && table[b[i].v]) return i;
      }
      return -1;
    }
    function compatNote(res, msg) {
      if (res.compat.notes.length < 60) res.compat.notes.push(msg);
    }
    function readAxes(b, res) {
      var axes = [];
      for (var k = 0; k < b.length; k++) {
        if (b[k].t !== 'id' || b[k].v.toUpperCase() !== 'AXIS_DESCR') continue;
        var attr = b[k + 1] && b[k + 1].t === 'id' ? b[k + 1].v.toUpperCase() : 'STD_AXIS';
        var ref = b[k + 2] ? b[k + 2].v : '';
        var ns = headerNums(b, k + 3);
        var tail = ns.length >= 3 ? ns.slice(-3) : ns;   // MaxAxisPoints, Lower, Upper
        axes.push({
          attr: attr, ref: ref,
          max: tail[0] ? tail[0].n : 0,
          lower: tail[1] ? tail[1].n : 0,
          upper: tail[2] ? tail[2].n : 0
        });
        res.compat.axisCount++;
      }
      return axes;
    }

    function readCommon(b, kind) {
      if (!b.length) return null;
      var o = { name: b[0].v, desc: b[1] && b[1].t === 'str' ? b[1].v : '', kind: kind };

      if (kind === 'CHARACTERISTIC') {
        var iType = -1;
        for (var t2 = 2; t2 < b.length; t2++) {
          if (b[t2].t === 'id' && CHAR_TYPES[b[t2].v.toUpperCase()]) { iType = t2; break; }
        }
        o.type = iType >= 0 ? b[iType].v.toUpperCase() : (b[2] ? b[2].v.toUpperCase() : 'VALUE');
        if (iType < 0) {
          res.compat.unknownTypes++;
          compatNote(res, o.name + ': 未知 CHARACTERISTIC 类型 «' + (b[2] ? b[2].v : '') + '»');
        }
        if (o.type === 'CURVE' || o.type === 'MAP') res.compat.curveMap++;

        // address = first numeric token after the type marker
        o.address = null;
        for (var a2 = (iType >= 0 ? iType : 2) + 1; a2 < b.length; a2++) {
          if (b[a2].t === 'num') { o.address = b[a2].n; break; }
          if (b[a2].t === 'id' && ATTR_STOP[b[a2].v.toUpperCase()] && b[a2].v.toUpperCase() !== 'DEPOSIT') break;
        }

        var iRl = idxOf(b, res.recordLayouts, 0);
        o.recordLayout = iRl >= 0 ? b[iRl].v : (b[4] ? b[4].v : '');
        if (iRl < 0 && o.recordLayout && o.recordLayout.toUpperCase() !== 'DEPOSIT') {
          res.compat.missingLayouts++;
          compatNote(res, o.name + ': 未知 RECORD_LAYOUT «' + o.recordLayout + '»');
        }

        var iCm = idxOf(b, res.compuMethods, 0);
        if (iCm >= 0) o.compuMethod = b[iCm].v;
        else {
          o.compuMethod = b[6] ? b[6].v : '';
          if (o.compuMethod) {
            res.compat.missingCompu++;
            compatNote(res, o.name + ': 未知 COMPU_METHOD «' + o.compuMethod + '»');
          }
        }
        // limits = the two numbers right after the conversion identifier
        var cn = headerNums(b, iCm >= 0 ? iCm + 1 : 0);
        if (iCm < 0 && cn.length >= 4) cn = cn.slice(-2);
        if (cn.length >= 2) { o.lower = cn[0].n; o.upper = cn[1].n; }
        else { o.lower = 0; o.upper = 0; compatNote(res, o.name + ': 缺少上下限'); }

        if (o.type === 'VAL_BLK') {
          var md = findKV(b, 'MATRIX_DIM');
          o.count = md ? md.n : (b.length > 9 && typeof b[9].n === 'number' ? b[9].n : 8);
        }
        o.axes = readAxes(b, res);
      } else {
        o.dataType = b[2] ? b[2].v.toUpperCase() : 'UBYTE';
        var mCm = idxOf(b, res.compuMethods, 0);
        o.compuMethod = mCm >= 0 ? b[mCm].v : (b[3] ? b[3].v : '');
        // ASAP2 header is Name LongId Datatype Conversion Lower Upper, but some
        // generators prepend extra numbers, so take the LAST two before the first
        // attribute keyword. Taking the first two picked up placeholders
        // (ABSactive "" UBYTE CM 0 0 0 255 → lower 0 / upper 0).
        var mn = headerNums(b, (mCm >= 0 ? mCm : 3) + 1);
        if (mn.length >= 4) mn = mn.slice(-2);
        if (mn.length >= 2) { o.lower = mn[0].n; o.upper = mn[1].n; }
        else { o.lower = 0; o.upper = 0; compatNote(res, o.name + ': 缺少上下限'); }
        if (!DATA_TYPES[o.dataType]) {
          res.compat.unknownDataTypes++;
          compatNote(res, o.name + ': 未知数据类型 «' + o.dataType + '»');
        }
      }

      var addr = findKV(b, 'ECU_ADDRESS');
      if (addr && typeof addr.n === 'number') o.address = addr.n;
      var sym = findKV(b, 'SYMBOL_LINK');
      o.symbol = sym ? sym.v : '';
      var rl = res.recordLayouts[o.recordLayout];
      o.dataType = o.dataType || (rl ? rl.dataType : 'UBYTE');
      if (!DATA_TYPES[o.dataType]) o.dataType = 'UBYTE';
      var order = findKV(b, 'BYTE_ORDER'), ext = findKV(b, 'ECU_ADDRESS_EXTENSION');
      o.byteOrder = order ? order.v : res.meta.byteOrder;
      o.readOnly = b.some(function (token) { return token.v === 'READ_ONLY'; });
      o.unsupportedAccess = !!((ext && ext.n !== 0) || findKV(b, 'BIT_MASK') ||
        !['MSB_FIRST', 'MSB_LAST'].includes(o.byteOrder) ||
        (kind === 'CHARACTERISTIC' && (!rl || !rl.direct)) || (kind === 'MEASUREMENT' && !DATA_TYPES[b[2] && b[2].v.toUpperCase()]));
      o.size = DATA_TYPES[o.dataType];
      var cm = res.compuMethods[o.compuMethod];
      o.unit = cm ? cm.unit : '';
      o.compu = cm || null;
      // Simulink placeholder addresses are literally 0x0000 with an @ECU_Address@ marker in raw text.
      if (o.address === 0 && new RegExp('@ECU_Address@' + escapeRe(o.name) + '@').test(text)) {
        o.placeholder = true; res.placeholderCount++;
        if (kind === 'CHARACTERISTIC') res.placeholderChars = (res.placeholderChars || 0) + 1;
      }
      return o;
    }

    // COMPU_METHOD / RECORD_LAYOUT must be parsed before characteristics.
    blocks(tokens, 'CHARACTERISTIC').forEach(function (b) {
      var o = readCommon(b, 'CHARACTERISTIC'); if (o) res.characteristics.push(o);
    });
    blocks(tokens, 'MEASUREMENT').forEach(function (b) {
      var o = readCommon(b, 'MEASUREMENT'); if (o) res.measurements.push(o);
    });
    blocks(tokens, 'AXIS_PTS').forEach(function (b) {
      if (!b.length) return;
      var o = { name: b[0].v, address: null, count: 0, lower: 0, upper: 0 };
      var ea = findKV(b, 'ECU_ADDRESS');
      if (ea && typeof ea.n === 'number') o.address = ea.n;
      var ic = idxOf(b, res.compuMethods, 0);
      // after the conversion come MaxAxisPoints, Lower, Upper
      var ns = headerNums(b, ic >= 0 ? ic + 1 : 3);
      if (ns.length >= 3) {
        ns = ns.slice(-3);
        o.count = ns[0].n; o.lower = ns[1].n; o.upper = ns[2].n;
      }
      res.axisPts[o.name] = o;
    });

    // XCP summary from IF_DATA blocks
    var ifd = blocks(tokens, 'IF_DATA');
    ifd.forEach(function (b) {
      var oc = findKV(b, 'XCP_ON_CAN');
      if (oc !== null) res.xcp = { hasXcpOnCan: true };
    });
    var cfg = {};
    [/CAN_ID_MASTER\s+(0x[0-9a-fA-F]+|\d+)/, /CAN_ID_SLAVE\s+(0x[0-9a-fA-F]+|\d+)/,
     /BAUDRATE\s+(\d+)/].forEach(function (re, i) {
      var m = clean.match(re);
      if (m) cfg[['master', 'slave', 'baudrate'][i]] = num(m[1]);
    });
    if (Object.keys(cfg).length) res.xcp = Object.assign({}, res.xcp || {}, cfg);

    return res;
  }
  function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  /* ---------- Intel HEX / S19 ---------- */
  function HexImage() {
    this.segments = [];  // {start, bytes: Uint8Array}
    this.count = 0;
  }
  HexImage.prototype.add = function (start, bytes) {
    if (!bytes.length) return;
    this.segments.push({ start: start, bytes: bytes });
    this.count += bytes.length;
  };
  HexImage.prototype.read = function (addr, len) {
    var out = new Uint8Array(len), filled = 0;
    for (var i = 0; i < this.segments.length; i++) {
      var s = this.segments[i], off = addr - s.start;
      if (off < 0 || off >= s.bytes.length) continue;
      var n = Math.min(len - filled, s.bytes.length - off);
      if (n <= 0) continue;
      out.set(s.bytes.subarray(off, off + n), filled);
      filled += n;
      if (filled === len) break;
    }
    return filled === len ? out : null;
  };
  HexImage.prototype.has = function (addr, len) { return !!this.read(addr, len); };

  function parseHex(text, format) {
    var img = new HexImage();
    var lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    var base = 0;
    if (format === 's19') {
      lines.forEach(function (line) {
        line = line.trim();
        if (!/^S[0-9]/i.test(line)) return;
        var type = line[1].toUpperCase();
        if (type === '0' || type === '5' || type === '7' || type === '8' || type === '9') return;
        var hex = line.slice(2);
        if (!/^[0-9a-fA-F]+$/.test(hex)) return;
        var count = parseInt(hex.slice(0, 2), 16);
        var addrLen = type === '1' ? 2 : type === '2' ? 3 : 4;
        var addr = parseInt(hex.slice(2, 2 + addrLen * 2), 16);
        var dataHex = hex.slice(2 + addrLen * 2, 2 + count * 2);
        var bytes = new Uint8Array(dataHex.length / 2);
        for (var i = 0; i < bytes.length; i++) bytes[i] = parseInt(dataHex.substr(i * 2, 2), 16);
        img.add(addr, bytes);
      });
      return img;
    }
    lines.forEach(function (line) {
      line = line.trim();
      if (!/^:/.test(line)) return;
      if (!/^:[0-9a-fA-F]+$/.test(line)) return;
      var count = parseInt(line.slice(1, 3), 16);
      var addr = parseInt(line.slice(3, 7), 16);
      var type = parseInt(line.slice(7, 9), 16);
      var data = line.slice(9, 9 + count * 2);
      // NOTE: << on values above 0x7FFF yields a signed int32 (0xA0CF0000
      // becomes negative), which silently produced negative addresses.
      if (type === 0x04) { base = (parseInt(data, 16) << 16) >>> 0; return; }
      if (type === 0x02) { base = (parseInt(data, 16) << 4) >>> 0; return; }
      if (type === 0x01 || type === 0x05) return;
      if (type !== 0x00) return;
      var bytes = new Uint8Array(data.length / 2);
      for (var i = 0; i < bytes.length; i++) bytes[i] = parseInt(data.substr(i * 2, 2), 16);
      img.add(base + addr, bytes);
    });
    return img;
  }

  function parseCsv(text) {
    var lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(function (l) { return l.trim(); });
    if (!lines.length) return { header: [], rows: [] };
    var header = lines[0].split(',').map(function (s) { return s.trim().replace(/^"|"$/g, ''); });
    var rows = lines.slice(1).map(function (l) {
      var cells = l.split(',').map(function (s) { return s.trim().replace(/^"|"$/g, ''); });
      var o = {};
      header.forEach(function (h, i) { o[h] = cells[i]; });
      return o;
    });
    return { header: header, rows: rows };
  }

  /* ---------- value decoding ---------- */
  function decodeValue(bytes, dataType, littleEndian) {
    if (!bytes) return null;
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    switch (dataType) {
      case 'UBYTE': case 'BOOLEAN': return bytes[0];
      case 'SBYTE': return view.getInt8(0);
      case 'UWORD': return view.getUint16(0, littleEndian);
      case 'SWORD': return view.getInt16(0, littleEndian);
      case 'ULONG': return view.getUint32(0, littleEndian);
      case 'SLONG': return view.getInt32(0, littleEndian);
      case 'FLOAT32_IEEE': case 'FLOAT32_TASKING': return view.getFloat32(0, littleEndian);
      case 'FLOAT64_IEEE': return view.getFloat64(0, littleEndian);
      default: return bytes[0];
    }
  }
  function encodeValue(v, dataType, littleEndian) {
    var len = DATA_TYPES[dataType] || 1;
    var out = new Uint8Array(len), view = new DataView(out.buffer);
    switch (dataType) {
      case 'UBYTE': case 'BOOLEAN': view.setUint8(0, Math.round(v)); break;
      case 'SBYTE': view.setInt8(0, Math.round(v)); break;
      case 'UWORD': view.setUint16(0, Math.round(v), littleEndian); break;
      case 'SWORD': view.setInt16(0, Math.round(v), littleEndian); break;
      case 'ULONG': view.setUint32(0, Math.round(v), littleEndian); break;
      case 'SLONG': view.setInt32(0, Math.round(v), littleEndian); break;
      case 'FLOAT32_IEEE': case 'FLOAT32_TASKING': view.setFloat32(0, v, littleEndian); break;
      case 'FLOAT64_IEEE': view.setFloat64(0, v, littleEndian); break;
      default: view.setUint8(0, Math.round(v));
    }
    return out;
  }
  function physical(raw, compu) {
    if (!compu) return raw;
    if (compu.type === 'IDENTICAL' || compu.type === 'TAB_VERB') return raw;
    if (compu.type === 'RAT_FUNC' && compu.coeff && compu.coeff.length === 6) {
      var c = compu.coeff;
      var den = c[3] * raw * raw + c[4] * raw + c[5];
      return den ? (c[0] * raw * raw + c[1] * raw + c[2]) / den : raw;
    }
    if (compu.type === 'LINEAR' && compu.coeff) return compu.coeff[0] * raw + compu.coeff[1];
    return raw;
  }
  function rawFromPhysical(p, compu) {
    if (!compu || compu.type === 'IDENTICAL') return p;
    if (compu.type === 'LINEAR' && compu.coeff) return (p - compu.coeff[1]) / compu.coeff[0];
    return NaN;
  }
  function fmtValue(v, fmt) {
    if (v === null || typeof v === 'undefined') return 'N/A';
    if (typeof v !== 'number' || !isFinite(v)) return String(v);
    var dec = 3;
    if (fmt && /^%(\d+)\.(\d+)/.test(fmt)) dec = Math.min(10, parseInt(fmt.match(/\.(\d+)/)[1], 10));
    if (Number.isInteger(v) && dec === 3) return String(v);
    return v.toFixed(dec);
  }

  function readBytesFromImage(img, addr, len) {
    var b = img.read(addr, len);
    if (!b) return null;
    var allFF = true, all00 = true;
    for (var i = 0; i < b.length; i++) { if (b[i] !== 0xFF) allFF = false; if (b[i] !== 0) all00 = false; }
    if (allFF || all00) return null; // uninitialised / padding → N/A
    return b;
  }

  global.Parsers = {
    stripComments: stripComments, tokenize: tokenize, blocks: blocks,
    parseA2l: parseA2l, parseHex: parseHex, parseCsv: parseCsv,
    decodeValue: decodeValue, encodeValue: encodeValue,
    physical: physical, rawFromPhysical: rawFromPhysical, fmtValue: fmtValue,
    readBytesFromImage: readBytesFromImage, DATA_TYPES: DATA_TYPES
  };
})(window);
