const assert = require('node:assert/strict');
const { test } = require('node:test');
global.window = globalThis;
require('../parsers.js');
require('../exporters.js');

const range = { start: 0x101, length: 8 };
const chars = [{ n: 'gain', a: 0x107, s: 1, dt: 'UBYTE' }];

function fixture() {
  return { segments: [
    { start: 0x100, bytes: Uint8Array.of(10, 11) },
    { start: 0x102, bytes: Uint8Array.of(12, 13) },
    { start: 0x106, bytes: Uint8Array.of(16, 17, 18, 19) }
  ] };
}

function snapshot(chunks) {
  return chunks.map(({ addr, bytes }) => [addr, Array.from(bytes)]);
}

for (const scope of ['whole', 'segment']) {
  test(scope + ' exports preserve the reference across edits and undo', () => {
    const image = fixture();
    for (const raw of [90, 91, undefined]) {
      const edits = raw === undefined ? {} : { gain: { raw } };
      const result = scope === 'whole'
        ? Exporters.collectWhole(chars, edits, image, range)
        : Exporters.collectRange(chars, edits, image, range.start, range.length);
      const target = raw ?? 17;
      const expected = scope === 'whole'
        ? [[0x100, [10, 11, 12, 13]], [0x106, [16, target, 18, 19]]]
        : [[0x101, [11, 12, 13]], [0x106, [16, target, 18]]];
      assert.deepEqual(snapshot(result.chunks), expected);
      assert.deepEqual(image, fixture());
      result.chunks.forEach(chunk => chunk.bytes.fill(0));
      assert.deepEqual(image, fixture());
    }
  });
}

test('extracted bytes are independently writable', () => {
  const image = fixture();
  const chunks = Exporters.rangeChunks(image, 0x107, 2);
  assert.deepEqual(snapshot(chunks), [[0x107, [17, 18]]]);
  chunks[0].bytes.fill(0);
  assert.deepEqual(image, fixture());
});
