/* exporters.js — turn working-page edits into calibration data files.
   Supports Intel HEX, Motorola S19 (S3) and raw BIN, so an ECU without XCP can
   still be calibrated: edit here → export → flash with your existing loader. */
(function (global) {
  'use strict';

  var P = global.Parsers;

  /* ---------- collect edit bytes ---------- */
  function parseEditKey(key) {
    var i = key.lastIndexOf('#');
    if (i < 0) return { name: key, idx: 0 };
    return { name: key.slice(0, i), idx: parseInt(key.slice(i + 1), 10) || 0 };
  }

  function collect(chars, edits, opts) {
    opts = opts || {};
    var littleEndian = opts.littleEndian !== false;
    var byName = {}, i;
    for (i = 0; i < chars.length; i++) byName[chars[i].n] = chars[i];

    var applied = 0, skipped = [], chunks = [];
    Object.keys(edits || {}).forEach(function (key) {
      var k = parseEditKey(key), c = byName[k.name], e = edits[key];
      if (!c) { skipped.push({ name: k.name, reason: '参数不在当前 A2L 中' }); return; }
      if (c.a == null) { skipped.push({ name: key, reason: '地址缺失' }); return; }
      var raw = (e && Object.prototype.hasOwnProperty.call(e, 'raw')) ? e.raw
        : P.rawFromPhysical(e.physical, c.cm ? { type: 'IDENTICAL' } : null);
      if (typeof raw !== 'number' || !isFinite(raw)) { skipped.push({ name: key, reason: '值无效' }); return; }
      var bytes;
      try { bytes = P.encodeValue(raw, c.dt, c.byteOrder ? c.byteOrder === 'MSB_LAST' : littleEndian); }
      catch (err) { skipped.push({ name: key, reason: '编码失败' }); return; }
      chunks.push({ addr: c.a + k.idx * (c.s || 1), bytes: bytes });
      applied++;
    });
    return { chunks: mergeChunks(chunks), applied: applied, skipped: skipped };
  }

  function mergeChunks(list) {
    if (!list.length) return [];
    list.sort(function (a, b) { return a.addr - b.addr; });
    var out = [list[0]];
    for (var i = 1; i < list.length; i++) {
      var prev = out[out.length - 1], cur = list[i];
      var prevEnd = prev.addr + prev.bytes.length;
      if (cur.addr <= prevEnd) {
        // overlap: later edit wins, extend if needed
        var need = cur.addr + cur.bytes.length - prev.addr;
        if (need > prev.bytes.length) {
          var grown = new Uint8Array(need);
          grown.set(prev.bytes, 0);
          prev.bytes = grown;
        }
        for (var k = 0; k < cur.bytes.length; k++) prev.bytes[cur.addr - prev.addr + k] = cur.bytes[k];
      } else {
        out.push(cur);
      }
    }
    return out;
  }

  /* ---------- whole-range export from a base image ---------- */
  // A HEX file is many small segments, so a naive single-segment read returns
  // null for any range longer than one record. Clip every overlapping segment
  // instead; bytes that are genuinely absent stay absent (never invented).
  function rangeChunks(image, start, length) {
    var end = start + length, out = [];
    if (!image || !image.segments) return out;
    image.segments.forEach(function (s) {
      var sEnd = s.start + s.bytes.length;
      if (sEnd <= start || s.start >= end) return;
      var from = Math.max(s.start, start), to = Math.min(sEnd, end);
      out.push({ addr: from, bytes: new Uint8Array(s.bytes.subarray(from - s.start, to - s.start)) });
    });
    return mergeChunks(out);
  }

  /* Whole-file package: keep every segment of the loaded image, then overlay the
     edits that fall inside the calibration range. This is what a flashing tool
     can consume directly, replacing the production S19/HEX verbatim. */
  function collectWhole(chars, edits, image, range, opts) {
    opts = opts || {};
    var base = [];
    (image && image.segments ? image.segments : []).forEach(function (sg) {
      base.push({ addr: sg.start >>> 0, bytes: new Uint8Array(sg.bytes) });
    });
    var e = collect(chars, edits, opts);
    var kept = e.chunks.filter(function (c) {
      if (!range) return true;
      return c.addr >= range.start && c.addr + c.bytes.length <= range.start + range.length;
    });
    return {
      chunks: mergeChunks(base.concat(kept)),
      applied: kept.length,
      skipped: e.skipped,
      outside: e.chunks.length - kept.length,
      baseBytes: base.reduce(function (n, c) { return n + c.bytes.length; }, 0)
    };
  }

  function collectRange(chars, edits, baseImage, start, length, opts) {
    var res = { chunks: [], applied: 0, skipped: [], covered: 0 };
    var base = rangeChunks(baseImage, start, length);
    base.forEach(function (c) { res.covered += c.bytes.length; });
    var e = collect(chars, edits, opts);
    res.applied = e.applied; res.skipped = e.skipped;
    res.chunks = mergeChunks(base.concat(e.chunks));
    return res;
  }

  /* ---------- writers ---------- */
  function hex2(b) { return ('0' + (b & 0xFF).toString(16).toUpperCase()).slice(-2); }
  function hex4(v) { return ('000' + (v & 0xFFFF).toString(16).toUpperCase()).slice(-4); }
  function hex8(v) { return ('0000000' + (v >>> 0).toString(16).toUpperCase()).slice(-8); }

  function record(bytes) {
    var sum = 0;
    for (var i = 0; i < bytes.length; i++) sum = (sum + bytes[i]) & 0xFF;
    return ':' + bytes.map(hex2).join('') + hex2((-sum) & 0xFF);
  }

  function intelHex(chunks, opts) {
    opts = opts || {};
    var per = opts.bytesPerLine || 32;
    var lines = [];
    var upper = -1;
    chunks.forEach(function (c) {
      var bytes = c.bytes, off = 0;
      while (off < bytes.length) {
        var addr = c.addr + off;
        var hi = (addr >>> 16) & 0xFFFF;
        if (hi !== upper) {
          upper = hi;
          // :02 0000 04 <upper16> CK  — length, 16-bit address 0000, type 04, data
          lines.push(record([0x02, 0x00, 0x00, 0x04, (hi >> 8) & 0xFF, hi & 0xFF]));
        }
        var n = Math.min(per, bytes.length - off, 0x10000 - (addr & 0xFFFF));
        var rec = [n, (addr >> 8) & 0xFF, addr & 0xFF, 0x00];
        for (var i = 0; i < n; i++) rec.push(bytes[off + i]);
        lines.push(record(rec));
        off += n;
      }
    });
    lines.push(':00000001FF');
    return lines.join('\n') + '\n';
  }

  function srec(chunks, opts) {
    opts = opts || {};
    var per = opts.bytesPerLine || 32;
    var lines = [];
    var name = (opts.name || 'CALIBRATION').substr(0, 20);
    var head = [];
    for (var i = 0; i < name.length; i++) head.push(name.charCodeAt(i) & 0xFF);
    lines.push(srecLine(0, 0, head));

    var count = 0;
    chunks.forEach(function (c) {
      var off = 0;
      while (off < c.bytes.length) {
        var n = Math.min(per, c.bytes.length - off);
        var data = [];
        for (var k = 0; k < n; k++) data.push(c.bytes[off + k]);
        lines.push(srecLine(3, c.addr + off, data));
        off += n; count++;
      }
    });
    // S5 = record count (switch to S6 when it exceeds 16 bits)
    if (count <= 0xFFFF) lines.push(srecLine(5, count, []));
    else lines.push(srecLine(6, count, []));
    lines.push(srecLine(7, chunks.length ? chunks[0].addr : 0, []));
    return lines.join('\n') + '\n';
  }

  function srecLine(type, addr, data) {
    var addrLen = (type === 0 || type === 1 || type === 5 || type === 9) ? 2
      : (type === 2 || type === 6) ? 3 : 4;
    var body = [];
    for (var i = addrLen - 1; i >= 0; i--) body.push((addr >>> (i * 8)) & 0xFF);
    data.forEach(function (b) { body.push(b & 0xFF); });
    var count = body.length + 1;                 // + checksum
    var rec = [count & 0xFF].concat(body);
    var sum = 0;
    for (var k = 0; k < rec.length; k++) sum = (sum + rec[k]) & 0xFF;
    return 'S' + type + rec.map(hex2).join('') + hex2((~sum) & 0xFF);
  }

  function bin(chunks) {
    if (!chunks.length) return { bytes: new Uint8Array(0), start: 0 };
    var start = chunks[0].addr;
    var end = start;
    chunks.forEach(function (c) { end = Math.max(end, c.addr + c.bytes.length); });
    var out = new Uint8Array(end - start);
    out.fill(0xFF);
    chunks.forEach(function (c) { out.set(c.bytes, c.addr - start); });
    return { bytes: out, start: start };
  }

  function checksum(chunks) {
    var sum = 0;
    chunks.forEach(function (c) {
      for (var i = 0; i < c.bytes.length; i++) sum = (sum + c.bytes[i]) >>> 0;
    });
    return sum >>> 0;
  }
  function coveredBytes(image, start, length) {
    return rangeChunks(image, start, length).reduce(function (n, c) { return n + c.bytes.length; }, 0);
  }

  function stats(chunks) {
    var bytes = 0, start = null, end = null;
    chunks.forEach(function (c) {
      bytes += c.bytes.length;
      var s = c.addr, e = c.addr + c.bytes.length;
      if (start === null || s < start) start = s;
      if (end === null || e > end) end = e;
    });
    return { bytes: bytes, start: start, end: end };
  }

  global.Exporters = {
    collect: collect, collectRange: collectRange, collectWhole: collectWhole,
    rangeChunks: rangeChunks, mergeChunks: mergeChunks,
    intelHex: intelHex, srec: srec, bin: bin, stats: stats,
    checksum: checksum, coveredBytes: coveredBytes,
    hex2: hex2, hex4: hex4, hex8: hex8, record: record, srecLine: srecLine
  };
})(typeof window !== 'undefined' ? window : globalThis);
