const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');

test('Preview Demo Admin is isolated from backend and provides local mock CRUD', async () => {
  const html = await fs.readFile(path.join(__dirname, '..', 'pages/admin/demo.html'), 'utf8');
  assert.match(html, /permalink: \/admin\/demo\//);
  assert.match(html, /layout: null/);
  assert.match(html, /Local Storage/);
  assert.match(html, /gisneyland-preview-demo-admin-v1/);
  assert.match(html, /新增資料/);
  assert.match(html, /儲存修改/);
  assert.match(html, /刪除本機假資料/);
  assert.match(html, /還原預設假資料/);
  assert.match(html, /一般工作人員（唯讀）/);
  assert.match(html, /const permissions=/);
  assert.doesNotMatch(html, /supabase-js|supabase-config|SUPABASE_URL|createClient|fetch\s*\(/i);
});
