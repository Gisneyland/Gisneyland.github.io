const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
test('Demo admin reuses the exact admin shell, stylesheet cascade and panel includes',()=>{
 const page=read('pages/admin/demo.html');
 const layout=read('_layouts/admin-demo.html');
 const real=read('pages/admin/index.html');
 assert.match(page,/layout: admin-demo/);
 for(const include of ['admin/shell-header.html','admin/login.html','admin/dashboard-nav.html','admin/panel-questionnaire.html','admin/panel-content.html','admin/panel-forms.html','admin/panel-finance.html','admin/panel-volunteer.html','admin/panel-operations.html','admin/panel-settings.html','admin/dialogs.html']) assert.ok(page.includes(include),include);
 const css=layout.match(/<link rel="stylesheet"[^>]+>/g)||[];
 const realCss=(read('_layouts/admin.html').match(/<link rel="stylesheet"[^>]+>/g)||[]);
 assert.deepEqual(css,realCss,'Demo and real admin must share exact stylesheet order');
 assert.doesNotMatch(layout,/<script[^>]+(?:supabase-js|supabase-config|supabase-data|staff-access|admin\\.js)/i);
 assert.match(layout,/gisneyland-admin-demo-v2/);
 assert.match(real,/layout: admin/);
});
test('Demo controller persists only local fixture data and never calls backend',()=>{
 const layout=read('_layouts/admin-demo.html');
 assert.match(layout,/localStorage/);
 assert.match(layout,/DEMO/);
 assert.doesNotMatch(layout,/fetch\s*\(|createClient|SUPABASE_URL|questionnaireSupabase/);
});
