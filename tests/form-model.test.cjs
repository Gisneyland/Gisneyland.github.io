const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const window = {};
vm.runInNewContext(
  fs.readFileSync(path.join(__dirname, '../assets/js/form-model.js'), 'utf8'),
  { window });
const model = window.FormModel;

const fields = [
  { key: 'name', label: '稱呼', type: 'text', required: true },
  { key: 'email', label: '信箱', type: 'email', required: true },
  { key: 'phone', label: '電話', type: 'phone', required: false },
  { key: 'date', label: '日期', type: 'date', required: false },
  { key: 'kind', label: '類型', type: 'radio', required: true, options: ['A', 'B'] },
  { key: 'topics', label: '主題', type: 'checkbox', required: false, options: ['X', 'Y'] },
  { key: 'note', label: '備註', type: 'textarea', required: false }
];

test('normalizeFields drops invalid fields, dedupes keys and options', () => {
  const normalized = model.normalizeFields([
    { key: 'name', label: '稱呼', type: 'text', required: true },
    { key: 'name', label: '重複', type: 'text' },
    { key: 'Bad Key!', label: '壞代碼', type: 'text' },
    { key: 'kind', label: '類型', type: 'select', options: ['A', 'A', ' B ', ''] },
    { key: 'empty', label: '無選項', type: 'radio', options: [] },
    { key: 'nope', label: '未知型別', type: 'file' },
    null, 'junk'
  ]);
  assert.deepEqual([...normalized.map(field => field.key)], ['name', 'field_3', 'kind']);
  assert.deepEqual([...normalized[2].options], ['A', 'B']);
});

test('validateDefinition catches slug, title, status and field problems', () => {
  assert.equal(model.validateDefinition({
    slug: 'volunteer-application', title: '志工', status: 'draft', fields
  }).length, 0);
  const errors = model.validateDefinition({
    slug: 'Bad Slug', title: '', status: 'live',
    fields: [{ key: 'a', label: '', type: 'text' }, { key: 'a', label: 'x', type: 'radio' }]
  });
  assert.ok(errors.length >= 4);
  assert.ok(model.validateDefinition({
    slug: 'ok-slug', title: 't', status: 'draft', fields: []
  }).some(message => message.includes('至少需要一個欄位')));
});

test('validateAnswers enforces required, types, options and drops unknown keys', () => {
  const ok = model.validateAnswers(fields, {
    name: ' 小明 ', email: 'a@b.co', phone: '0912-345-678',
    date: '2026-12-20', kind: 'A', topics: ['X', 'X'], note: 'hi',
    injected: 'drop me'
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.answers.name, '小明');
  assert.deepEqual([...ok.answers.topics], ['X']);
  assert.equal('injected' in ok.answers, false);

  const bad = model.validateAnswers(fields, {
    email: 'not-an-email', phone: 'abc', date: '2026-02-30',
    kind: 'C', topics: ['Z'], note: 'x'.repeat(4001)
  });
  assert.equal(bad.ok, false);
  assert.deepEqual(Object.keys(bad.errors).sort(),
    ['date', 'email', 'kind', 'name', 'note', 'phone', 'topics']);
});

test('validateAnswers allows empty optional fields and rejects non-string scalars', () => {
  const result = model.validateAnswers(fields, {
    name: '小明', email: 'a@b.co', kind: 'B', phone: '', topics: []
  });
  assert.equal(result.ok, true);
  assert.equal('phone' in result.answers, false);
  const wrongType = model.validateAnswers(fields, {
    name: 123, email: 'a@b.co', kind: 'B'
  });
  assert.equal(wrongType.ok, false);
  assert.ok(wrongType.errors.name);
});

test('csv export escapes quotes and neutralizes formula injection', () => {
  assert.equal(model.csvCell('=2+5'), '"\'=2+5"');
  assert.equal(model.csvCell('  +cmd'), '"\'  +cmd"');
  assert.equal(model.csvCell('@SUM(A1)'), '"\'@SUM(A1)"');
  assert.equal(model.csvCell('-1'), '"\'-1"');
  assert.equal(model.csvCell('a"b'), '"a""b"');
  assert.equal(model.csvCell(['X', 'Y']), '"X、Y"');
  const csv = model.submissionsToCsv(fields, [{
    submitted_at: '2026-12-19T00:00:00Z', status: 'new',
    answers: { name: '=HYPERLINK("x")', email: 'a@b.co', kind: 'A', topics: ['X', 'Y'] }
  }]);
  const lines = csv.split('\r\n');
  assert.ok(lines[0].includes('"稱呼"'));
  assert.ok(lines[1].includes('"\'=HYPERLINK(""x"")"'));
  assert.ok(lines[1].includes('"新收件"'));
  assert.ok(lines[1].includes('"X、Y"'));
});
