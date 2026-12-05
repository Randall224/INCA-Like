/* measurefiles.js — import measurement recordings so calibration curves and bus
   signals can share one time axis. Deliberately NOT a bus analyser: DBC decoding
   belongs to CANoe_Like; here we only need plottable series.
   Supported: Vector ASC logs and measurement CSV (one time column + numeric columns). */
(function (global) {
  'use strict';

  var ASC_RE = /^\s*([\d.]+)\s+(?:\d+\s+)?([0-9A-Fa-f]+)x?\s+(Rx|Tx)\s+d\s+(\d+)\s+((?:[0-9A-Fa-f]{2}\s*)+)/;

  function firstTime(points) { return points.length ? points[0].t : 0; }

  function normalize(points, mode) {
    if (mode === 'keep' || !points.length) return points;
    var t0 = firstTime(points);
    return points.map(function (p) { return { t: p.t - t0, v: p.v }; });
  }

  /* Vector ASC: "0.123456 1  1A0  Rx  d 8 12 34 ..." */
  function parseAsc(text, opts) {
    opts = opts || {};
    var byId = {}, order = [], lines = text.split(/\r?\n/), t0 = null;
    lines.forEach(function (line) {
      var m = ASC_RE.exec(line);
      if (!m) return;
      var t = parseFloat(m[1]);
      var id = parseInt(m[2], 16);
      var dlc = parseInt(m[4], 10);
      var data = m[5].trim().split(/\s+/).slice(0, dlc).map(function (h) { return parseInt(h, 16); });
      if (!data.length) return;
      if (t0 === null) t0 = t;
      if (!byId[id]) { byId[id] = []; order.push(id); }
      byId[id].push({ t: t, data: data });
    });
    var series = order.map(function (id) {
      var frames = byId[id];
      var wide = frames.some(function (f) { return f.data.length >= 2; });
      var points = frames.map(function (f) {
        var v = wide ? (f.data[0] << 8) | f.data[1] : f.data[0];
        return { t: f.t, v: v };
      });
      var label = '0x' + id.toString(16).toUpperCase().padStart(3, '0') +
        (wide ? ' b0-1 (BE u16)' : ' b0 (u8)');
      return { name: label, id: id, points: normalize(points, opts.align), count: frames.length };
    });
    return { kind: 'asc', series: series, t0: t0, frameCount: order.reduce(function (n, id) { return n + byId[id].length; }, 0) };
  }

  /* Measurement CSV: first row = headers, one time column, rest numeric. */
  function parseCsvSeries(text, opts) {
    opts = opts || {};
    var lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(function (l) { return l.trim(); });
    if (lines.length < 2) return { kind: 'csv', series: [] };
    var header = splitCsvLine(lines[0]);
    var tIdx = header.findIndex(function (h) { return /^(t|time|timestamp|时间|秒)/i.test(h.trim()); });
    if (tIdx < 0) tIdx = 0;
    var cols = [];
    header.forEach(function (h, i) { if (i !== tIdx) cols.push({ name: h.trim() || ('列' + (i + 1)), i: i }); });
    var acc = cols.map(function () { return []; });
    for (var r = 1; r < lines.length; r++) {
      var cells = splitCsvLine(lines[r]);
      var t = parseFloat(cells[tIdx]);
      if (!isFinite(t)) continue;
      cols.forEach(function (c, k) {
        var v = parseFloat(cells[c.i]);
        if (isFinite(v)) acc[k].push({ t: t, v: v });
      });
    }
    var series = cols.filter(function (c, k) { return acc[k].length; }).map(function (c, k) {
      var kk = cols.indexOf(c);
      return { name: c.name, points: normalize(acc[kk], opts.align), count: acc[kk].length };
    });
    return { kind: 'csv', series: series };
  }

  function splitCsvLine(line) {
    var out = [], cur = '', q = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',' || ch === ';' || ch === '\t') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }

  function parseAny(text, fileName, opts) {
    if (/\.asc$/i.test(fileName || '')) return parseAsc(text, opts);
    // a CSV that looks like an ASC log still gets the ASC parser
    if (/^\s*[\d.]+\s+\d*\s*[0-9A-Fa-f]+x?\s+(Rx|Tx)\s+d\s+\d+/m.test(text)) return parseAsc(text, opts);
    return parseCsvSeries(text, opts);
  }

  global.MeasureFiles = { parseAsc: parseAsc, parseCsvSeries: parseCsvSeries, parseAny: parseAny, normalize: normalize };
})(typeof window !== 'undefined' ? window : globalThis);
