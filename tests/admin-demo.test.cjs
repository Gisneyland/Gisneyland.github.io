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
 const scripts=html=>[...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(match=>match[1]).filter(src=>!src.includes('supabase-js')&&!src.includes('supabase-config'));
 assert.deepEqual(scripts(layout),scripts(read('_layouts/admin.html')),'Demo must load the same admin modules in the same order; only the Supabase SDK/config are replaced');
 assert.doesNotMatch(layout,/<script[^>]+(?:supabase-js|supabase-config)/i);
 assert.match(layout,/supabase-data\.js/);
 assert.match(layout,/staff-access\.js/);
 assert.match(layout,/admin\.js/);
 assert.match(layout,/gisneyland-admin-demo-data-v3/);
 assert.match(real,/layout: admin/);
});
test('Demo controller persists only local fixture data and never calls backend',()=>{
 const layout=read('_layouts/admin-demo.html');
 assert.match(layout,/localStorage/);
 assert.match(layout,/DEMO/);
 assert.match(layout,/window\.questionnaireSupabase=client/);
 assert.match(layout,/async signInWithPassword/);
 assert.match(layout,/async signOut/);
 assert.match(layout,/Demo mode blocks external network requests/);
 assert.doesNotMatch(layout,/createClient|SUPABASE_URL|adivkorccnvtboffzvfz\.supabase\.co/);
});

test('Demo fails loudly for unimplemented RPC and Edge Function workflows',()=>{
 const layout=read('_layouts/admin-demo.html');
 assert.match(layout,/DEMO_RPC_NOT_IMPLEMENTED/);
 assert.match(layout,/Demo RPC not implemented: \$\{name\}/);
 assert.match(layout,/DEMO_FUNCTION_NOT_IMPLEMENTED/);
 assert.match(layout,/Demo function not implemented: \$\{name\}/);
 assert.match(layout,/async rpc\(name,args=\{\}\)\{[\s\S]*?return \{data:null,error:\{code:'DEMO_RPC_NOT_IMPLEMENTED'/);
 assert.match(layout,/functions:\{async invoke\(name\)\{return \{data:null,error:\{code:'DEMO_FUNCTION_NOT_IMPLEMENTED'/);
});

test('Demo triage provides a permission-scoped local staff approval queue',()=>{
 const layout=read('_layouts/admin-demo.html');
 assert.match(layout,/triage_actions:\[\]/);
 assert.match(layout,/if\(name==='triage_list'\)/);
 assert.match(layout,/kind:'staff_pending'/);
 assert.match(layout,/if\(name==='triage_set_state'\)/);
 assert.match(layout,/DEMO_TRIAGE_PERMISSION_DENIED/);
 assert.match(layout,/Snooze days must be 1-30/);
});

test('Demo query upsert honours composite onConflict keys',()=>{
 const layout=read('_layouts/admin-demo.html');
 assert.match(layout,/upsert\(rows,options=\{\}\)/);
 assert.match(layout,/String\(options\.onConflict\|\|'id'\)/);
 assert.match(layout,/keys\.every\(key=>row\[key\]===item\[key\]\)/);
});
test('Demo calendar uses local fictional outreach fixtures instead of external functions',()=>{
 const layout=read('_layouts/admin-demo.html');
 const content=read('assets/js/admin-content.js');
 assert.match(layout,/outreach_slot_changes:\[\]/);
 assert.match(content,/if \(window\.GISNEYLAND_DEMO_MODE\)/);
 assert.match(content,/新竹市（虛構）/);
 assert.match(content,/supabase\.from\('outreach_slot_changes'\)/);
});

test('Demo volunteer portal distinguishes unregistered staff from its volunteer fixture',()=>{
 const layout=read('_layouts/admin-demo.html');
 assert.match(layout,/volunteer_profiles:\[\{user_id:'demo-volunteer'/);
 assert.match(layout,/if\(name==='volunteer_my_summary'\)/);
 assert.match(layout,/Volunteer profile required/);
 assert.match(layout,/name==='volunteer_my_groups'\|\|name==='volunteer_my_slots'\|\|name==='volunteer_my_invites'/);
});

test('Demo cash ledger enforces role rules, request idempotency and daily totals',()=>{
 const layout=read('_layouts/admin-demo.html');
 assert.match(layout,/if\(name==='record_cash_ledger_event'\)/);
 assert.match(layout,/Cash receipt already exists/);
 assert.match(layout,/Cash ledger request already used with different input/);
 assert.match(layout,/Accounting access is read-only/);
 assert.match(layout,/Cash receive permission required/);
 assert.match(layout,/Only administrators can change cash receive permission/);
 assert.match(layout,/if\(name==='get_accounting_cash_day_total'\|\|name==='list_accounting_cash_events'\)/);
 assert.match(layout,/cash_ledger_events:\[/);
});

test('Demo inventory fixtures enforce stock consultation and inventory-management permissions',()=>{
 const layout=read('_layouts/admin-demo.html');
 assert.match(layout,/screening_stock_lots:\[\{id:'DEMO-LOT-001'/);
 assert.match(layout,/if\(name==='list_screening_stock_lots'\|\|name==='get_screening_stock_usage'\)/);
 assert.match(layout,/Questionnaire consultation permission required/);
 assert.match(layout,/if\(name==='assign_stock_lot_item'\)/);
 assert.match(layout,/Inventory permission required/);
 assert.match(layout,/if\(name==='get_center_health'\)/);
 assert.match(layout,/lots_without_product/);
});


test('Demo accounting payment lookup is local, permission-gated and validates date filters',()=>{
 const layout=read('_layouts/admin-demo.html');
 assert.match(layout,/list_accounting_payment_orders/);
 assert.match(layout,/get_accounting_payment_order/);
 assert.match(layout,/Accounting read permission required/);
 assert.match(layout,/DEMO-LINEPAY-001/);
 assert.match(layout,/p_start_day/);
 assert.match(layout,/p_before_created_at/);
 assert.match(layout,/next_cursor:candidates.length>50/);
});


test('Demo reconciliation actions are permission-gated and month close is irreversible',()=>{
 const layout=read('_layouts/admin-demo.html');
 assert.match(layout,/get_reconciliation_overview/);
 assert.match(layout,/list_reconciliation_items/);
 assert.match(layout,/set_reconciliation_resolution/);
 assert.match(layout,/close_reconciliation_month/);
 assert.match(layout,/Only completed months can be closed/);
 assert.match(layout,/This month is already closed/);
 assert.match(layout,/Open reconciliation items require acknowledgement/);
 assert.match(layout,/Reconciliation administrator permission required/);
});

test('Demo POS provides local fictional products, stock, and isolated shift fixtures',()=>{
 const layout=read('_layouts/admin-demo.html');
 assert.match(layout,/pos_shifts:\[\]/);
 assert.match(layout,/pos_sales:\[\]/);
 assert.match(layout,/pos_sale_items:\[\]/);
 assert.match(layout,/pos_stock_movements:\[/);
 assert.match(layout,/DEMO-POS-001/);
 assert.match(layout,/DEMO-POS-002/);
 assert.match(layout,/sellable:true/);
});
test('Demo POS implements the complete local register RPC contract',()=>{
 const layout=read('_layouts/admin-demo.html');
 for(const rpc of ['pos_current_shift','pos_open_shift','pos_list_items','pos_checkout','pos_shift_summary','pos_void_sale','pos_restock','pos_close_shift','pos_open_shift_alerts']) {
  assert.ok(layout.includes("name==='"+rpc+"'"),rpc);
 }
 assert.match(layout,/Open your own shift first/);
 assert.match(layout,/A shift is already open/);
 assert.match(layout,/Insufficient stock/);
 assert.match(layout,/Cash receipt already exists/);
 assert.match(layout,/Administrator required/);
 assert.match(layout,/Stock cannot go below zero/);
 assert.match(layout,/DEMO-P/);
});
test('Demo POS enforces local idempotency, inventory permissions, and shift ownership',()=>{
 const layout=read('_layouts/admin-demo.html');
 assert.match(layout,/x\.cashier_id===p\.user_id&&x\.request_id===request/);
 assert.match(layout,/p\.account_role!=='administrator'&&shift\.opened_by!==p\.user_id/);
 assert.match(layout,/permissions\.includes\('inventory\.manage'\)/);
 assert.match(layout,/sale\.voided_at/);
 assert.match(layout,/shift\.closed_at/);
});

test('Demo offers one-click local login and a live permission persona switcher',()=>{
 const page=read('pages/admin/demo.html');
 assert.match(page,/id="demo-quick-login"/);
 assert.match(page,/直接進入測試後台/);
 assert.match(page,/id="demo-role"/);
 assert.match(page,/id="demo-reset"/);
 for(const role of ['administrator','content','finance','volunteer','staff']) assert.match(page,new RegExp('value="'+role+'"'));
 assert.match(page,/form\.requestSubmit\(\)/);
 assert.match(page,/event\.stopImmediatePropagation\(\)/);
 assert.match(page,/await window\.questionnaireSupabase\.auth\.signOut\(\)/);
 assert.match(page,/staff-profile-ready/);
 assert.match(page,/localStorage\.removeItem\('gisneyland-admin-demo-session-v3'\)/);
});

test('Demo-only test tools do not alter the production admin layout',()=>{
 const demo=read('pages/admin/demo.html');
 const real=read('_layouts/admin.html');
 assert.match(demo,/PREVIEW ONLY/);
 assert.match(demo,/<style>/);
 assert.doesNotMatch(real,/admin-demo-tools/);
 assert.doesNotMatch(real,/demo-quick-login/);
});
