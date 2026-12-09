const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {spawnSync} = require('node:child_process');
const {test} = require('node:test');
const root = path.resolve(__dirname, '..');
const {render} = require('../tools/gen-demo.js');
const published = fs.readFileSync(path.join(root, 'demo-data.js'), 'utf8');

test('public fixture rebuilds exactly without calibration input', () => {
  assert.equal(render(), published);
  const result = spawnSync(process.execPath, ['tools/gen-demo.js', 'private.a2l'], {cwd:root});
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(path.join(root, 'demo-data.js'), 'utf8'), published);
});

test('local conversion cannot replace the public fixture', () => {
  const result = spawnSync(process.execPath,
    ['tools/convert-local.js', 'private.a2l', 'private.hex', 'demo-data.js'], {cwd:root, encoding:'utf8'});
  assert.match(result.stderr, /outside this checkout/);
  assert.equal(fs.readFileSync(path.join(root, 'demo-data.js'), 'utf8'), published);
});

test('synthetic reference bytes match every control and both axes', () => {
  const ctx = {window:{}};
  for (const file of ['parsers.js','demo-data.js']) vm.runInNewContext(fs.readFileSync(path.join(root,file),'utf8'),ctx);
  const {DEMO_DATA:d, Parsers:p} = ctx.window;
  const image = p.parseHex(d.referenceHex);
  for (const c of d.characteristics) {
    const values = c.b || [c.p];
    for (const [i,value] of values.entries()) {
      const raw = p.decodeValue(image.read(c.a + c.s*i,c.s),c.dt,true);
      assert.equal(p.physical(raw,d.compuMethods[c.cm]),value);
    }
  }
  assert.deepEqual(Array.from(image.read(d.axisPts.ColumnPosition.address, 6)),[2,0,7,0,16,0]);
  assert.deepEqual(Array.from(image.read(d.axisPts.RowPosition.address, 4)),[3,0,11,0]);
});

test('private conversion creates a separate new file and preserves existing output', t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'inca-convert-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const inputs = ['input.a2l', 'input.hex', 'private.js'].map(name => path.join(dir, name));
  fs.writeFileSync(inputs[0], '/begin COMPU_METHOD Direct "" IDENTICAL "%1.0" "" /end COMPU_METHOD\n' +
    '/begin RECORD_LAYOUT Byte FNC_VALUES 1 UBYTE COLUMN_DIR DIRECT /end RECORD_LAYOUT\n' +
    '/begin CHARACTERISTIC Local "" VALUE 0x100 Byte 0 Direct 0 255 /end CHARACTERISTIC');
  fs.writeFileSync(inputs[1], ':010100002AD4\n:00000001FF\n');
  const run = () => spawnSync(process.execPath,['tools/convert-local.js', ...inputs],{cwd:root,encoding:'utf8'});
  assert.equal(run().status, 0);
  const converted = fs.readFileSync(inputs[2], 'utf8');
  const ctx = {window:{}};
  vm.runInNewContext(converted,ctx);
  assert.equal(ctx.window.DEMO_DATA.characteristics[0].r, 42);
  assert.notEqual(run().status, 0);
  assert.equal(fs.readFileSync(inputs[2],'utf8'), converted);
  assert.equal(fs.readFileSync(path.join(root,'demo-data.js'),'utf8'),published);
});
