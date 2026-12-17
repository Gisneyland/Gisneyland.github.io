const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../assets/js/qr-code.js'), 'utf8'), { window, TextEncoder, RangeError });
const { QrCode } = window;
const BLOCKS = [null, [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37]];

// Independent reader: format check, unmask, de-interleave, verify Reed-Solomon parity, decode byte mode.
function decode({ modules, fixed, version, size }) {
  const read = (x, y) => (modules[y][x] ? 1 : 0);
  let format = 0;
  for (let i = 0; i <= 5; i += 1) format |= read(8, i) << i;
  format |= read(8, 7) << 6 | read(8, 8) << 7 | read(7, 8) << 8;
  for (let i = 9; i < 15; i += 1) format |= read(14 - i, 8) << i;
  let copy = 0;
  for (let i = 0; i < 8; i += 1) copy |= read(size - 1 - i, 8) << i;
  for (let i = 8; i < 15; i += 1) copy |= read(8, size - 15 + i) << i;
  assert.equal(format, copy);
  const data = (format ^ 0x5412) >> 10;
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  assert.equal(((data << 10) | rem) ^ 0x5412, format);
  assert.equal(data >> 3, 0);
  const mask = data & 7;
  const tests = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => ((((x + y) % 2) + ((x * y) % 3)) % 2) === 0];
  const bits = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - v : v;
        if (!fixed[y][x]) bits.push(read(x, y) ^ (tests[mask](x, y) ? 1 : 0));
      }
    }
  }
  const codewords = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) codewords.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  const [ec, b1, d1, b2, d2] = BLOCKS[version];
  const count = b1 + b2;
  const lengths = Array.from({ length: count }, (_, i) => (i < b1 ? d1 : d2));
  const blocks = lengths.map(() => ({ data: [], ec: [] }));
  let at = 0;
  for (let i = 0; i < Math.max(d1, d2); i += 1) blocks.forEach((block, n) => { if (i < lengths[n]) block.data.push(codewords[at++]); });
  for (let i = 0; i < ec; i += 1) blocks.forEach(block => block.ec.push(codewords[at++]));
  const poly = QrCode.divisor(ec);
  blocks.forEach(block => assert.deepEqual(Array.from(QrCode.remainder(block.data, poly)), block.ec));
  const stream = blocks.flatMap(block => block.data).map(byte => byte.toString(2).padStart(8, '0')).join('');
  assert.equal(stream.slice(0, 4), '0100');
  const length = parseInt(stream.slice(4, 12), 2);
  const out = [];
  for (let i = 0; i < length; i += 1) out.push(parseInt(stream.slice(12 + i * 8, 20 + i * 8), 2));
  return Buffer.from(out).toString('utf8');
}

test('QR matrices round-trip through an independent reader for several versions', () => {
  for (const text of ['A', 'https://gisneyland.github.io/checkin/?t=2f6f0e0a-1b9c-4c53-9a58-0f4d3f6e7a11',
    'x'.repeat(100), 'y'.repeat(150), '活動簽到 ' + 'z'.repeat(90)]) {
    assert.equal(decode(QrCode.build(text)), text);
  }
});

test('finder patterns are placed in three corners and oversized text is rejected', () => {
  const { modules, size } = QrCode.build('hello');
  for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    assert.ok(modules[y][x] && modules[y + 3][x + 3] && !modules[y + 1][x + 1] && modules[y + 6][x + 6]);
  }
  assert.throws(() => QrCode.build('x'.repeat(200)), RangeError);
});
