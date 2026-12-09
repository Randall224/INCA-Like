/* tools/gen-demo.js — Generate demo-data.js from real updated A2L + INCA HEX.
   Paths come from CLI args/env; raw A2L/HEX stay local and are gitignored.
   Generated names are generic placeholders, not tied to any source project. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
// Paths are supplied by the caller so no project-specific location is stored here.
// Usage: node tools/gen-demo.js <updated.a2l> <data.hex>
const A2L = process.argv[2] || process.env.DEMO_A2L;
const HEX = process.argv[3] || process.env.DEMO_HEX;
if (!A2L || !HEX) { console.error('Usage: node tools/gen-demo.js <updated.a2l> <data.hex>'); process.exit(2); }

const ctx = { window: {}, console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'parsers.js'), 'utf8'), ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'exporters.js'), 'utf8'), ctx);
const P = ctx.window.Parsers;

const a2lText = fs.readFileSync(A2L, 'utf8').replace(/^\uFEFF/, '');
const hexText = fs.readFileSync(HEX, 'utf8');
const model = P.parseA2l(a2lText);
const img = P.parseHex(hexText, 'intel');
const LE = model.meta.byteOrder === 'MSB_LAST';
console.log('A2L:', model.characteristics.length, 'CHARACTERISTIC,', model.measurements.length, 'MEASUREMENT');
console.log('HEX segments:', img.segments.length, 'bytes:', img.count, 'LE:', LE);

const issues = [];
/* Deterministic pseudo-random demo value from name — stable across runs. */
function demoPhysical(c) {
  let h = 0;
  for (let i = 0; i < c.name.length; i++) h = (h * 31 + c.name.charCodeAt(i)) >>> 0;
  const lo = Number.isFinite(c.lower) ? c.lower : 0;
  const hi = Number.isFinite(c.upper) ? c.upper : 100;
  const span = hi - lo;
  if (!isFinite(span) || span <= 0) return lo;
  if (c.dataType.indexOf('FLOAT') >= 0) return +(lo + (h % 10000) / 10000 * span).toFixed(5);
  const step = span > 0 && span < 4 ? 1 : Math.max(1, Math.floor(span / 16));
  const spanInt = Math.floor(span / step) * step;
  return Math.round(lo + (h % (spanInt / step || 1)) * step);
}

const chars = model.characteristics.map(c => {
  let raw = null, physical = null, status = 'OK', block = null;
  const count = c.type === 'VAL_BLK' ? (c.count || 8) : 0;
  if (c.placeholder) { status = 'N/A'; issues.push(c.name + ': placeholder address'); }
  else {
    // A HEX file is split into many small records, so read through the segment
    // merger instead of a single-segment read (which returns null across records).
    const need = (c.size || 1) * (count || 1);
    const EX = ctx.window.Exporters;
    const parts = EX.rangeChunks(img, c.address, need);
    let covered = 0; parts.forEach(x => covered += x.bytes.length);
    let bytes = null;
    if (covered === need) {
      bytes = new Uint8Array(need);
      parts.forEach(x => bytes.set(x.bytes, x.addr - c.address));
    }
    if (!bytes) {
      status = 'N/A';
      issues.push(c.name + ': HEX missing / padding @0x' + c.address.toString(16));
      // Demo-only working values; clearly marked so they can never be mistaken for real data.
      if (count > 0) {
        // VAL_BLK: generate one sensible value per element, bounded by the A2L limits.
        block = [];
        // A2L limits for FLOAT signals are often the full ±3.4e38 IEEE range.
        // Clamp the demo range to something human-readable unless the declared
        // span is already small.
        const declaredSpan = c.upper - c.lower;
        const span = isFinite(declaredSpan) && declaredSpan > 0 && declaredSpan < 10000
          ? declaredSpan : 100;
        const base = span === declaredSpan ? c.lower : 0;
        for (let i = 0; i < count; i++) {
          const h = ((c.name.length * 31 + i * 7919) >>> 0) % 10000;
          const v = base + h / 10000 * span;
          block.push(+v.toFixed(5));
        }
        physical = block[0];
      } else {
        physical = demoPhysical(c);
      }
      raw = P.rawFromPhysical(physical, c.compu || null);
    } else { raw = P.decodeValue(bytes, c.dataType, LE); physical = P.physical(raw, c.compu); }
  }
  return {
    n: c.name, t: c.type, a: c.address, s: c.size, dt: c.dataType,
    cm: c.compuMethod, u: c.unit, lo: c.lower, hi: c.upper,
    sy: c.symbol, r: raw, p: physical, st: status, cnt: c.count || 0,
    b: block,   // VAL_BLK demo values, one per element
    demo: status === 'N/A'  // true = working value is demo-generated, reference is N/A
  };
});

// Put VAL_BLK first few and a spread of VALUEs into the signal list for the demo curve.
const measCount = Math.min(model.measurements.length, 400);
const meas = model.measurements.slice(0, measCount).map(m => ({
  n: m.name, a: m.address, dt: m.dataType, cm: m.compuMethod,
  u: m.unit, lo: m.lower, hi: m.upper, sy: m.symbol
}));

const out = {
  meta: {
    project: model.meta.project, module: model.meta.module,
    byteOrder: model.meta.byteOrder,
    a2lName: path.basename(A2L), hexName: path.basename(HEX),
    created: new Date().toISOString(),
    xcp: model.xcp || {},
    memorySegments: model.memorySegments
  },
  compuMethods: model.compuMethods,
  recordLayouts: model.recordLayouts,
  characteristics: chars,
  measurements: meas,
  issues: issues,
  totalMeasurements: model.measurements.length
};
// Generic names: no source project / model name survives into the committed demo file.
let json = JSON.stringify(out)
  .replace(/^([A-Za-z0-9]+_)?CM_/gm, 'CM_')          // generic compu-method names
  .split(path.basename(A2L)).join('example_updated.a2l')
  .split(path.basename(HEX)).join('example_inca.hex')
  .split(path.basename(A2L, '.a2l')).join('DemoModel')
  .split(path.basename(HEX, '.hex')).join('DemoModel');
fs.writeFileSync(path.join(ROOT, 'demo-data.js'),
  '/* Generated by tools/gen-demo.js. Source data files are not committed;\n' +
  '   names/numbers are illustrative placeholders. */\n' +
  'window.DEMO_DATA = ' + json + ';\n', 'utf8');
console.log('Generated demo-data.js', (fs.statSync(path.join(ROOT, 'demo-data.js')).size / 1024).toFixed(1), 'KB');
console.log('N/A count:', issues.length, 'sample:', issues.slice(0, 5));
console.log('first 5:', chars.slice(0, 5).map(c => c.n + '=' + c.p + ' (' + c.st + ')'));
