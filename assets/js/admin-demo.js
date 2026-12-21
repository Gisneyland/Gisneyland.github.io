(function(){
'use strict';
const $=id=>document.getElementById(id);
const KEY='gisneyland-admin-demo-v2';
const tabs=[...document.querySelectorAll('.admin-tab')];
const panels=[...document.querySelectorAll('.admin-tab-panel')];
const access={
 administrator:tabs.map(t=>t.id),
 content:['admin-tab-content','admin-tab-forms','admin-tab-settings'],
 finance:['admin-tab-finance','admin-tab-settings'],
 volunteer:['admin-tab-volunteer','admin-tab-inventory','admin-tab-attendance','admin-tab-settings'],
 staff:['admin-tab-questionnaire','admin-tab-content','admin-tab-forms','admin-tab-finance','admin-tab-volunteer','admin-tab-inventory','admin-tab-attendance']
};
const fixtures={
 'admin-panel-questionnaire':[['DEMO-001','2026-12-01','已完成'],['DEMO-002','2026-12-03','待處理']],
 'admin-panel-content':[['冬季社群交流日','活動','草稿'],['年度成果回顧','新聞','已發布']],
 'admin-panel-forms':[['志工報名表','12 筆（虛構）','開放中']],
 'admin-panel-finance':[['DEMO-CASH-001','NT$ 1,200','已入帳'],['DEMO-RECEIPT-002','NT$ 500','待確認']],
 'admin-panel-volunteer':[['林小安（假名）','入口引導','已排班'],['陳小明（假名）','場地支援','待確認']],
 'admin-panel-inventory':[['活動背心','24 件（假資料）','可用'],['摺疊桌','8 張（假資料）','可用']],
 'admin-panel-attendance':[['冬季社群交流日','志工 12 人（假資料）','尚未簽到']]
};
let records;
try{records=JSON.parse(localStorage.getItem(KEY))||fixtures;}catch(_){records=fixtures;}
function persist(){try{localStorage.setItem(KEY,JSON.stringify(records));}catch(_){}}
function showPanel(tabId){
 const panelId=tabId.replace('admin-tab-','admin-panel-');
 tabs.forEach(t=>{const selected=t.id===tabId;t.setAttribute('aria-selected',String(selected));t.tabIndex=selected?0:-1;});
 panels.forEach(p=>{p.hidden=p.id!==panelId;});
}
function renderFixtures(){
 Object.entries(fixtures).forEach(([id,rows])=>{
  const panel=document.getElementById(id);if(!panel)return;
  let section=panel.querySelector('[data-demo-fixtures]');
  if(!section){section=document.createElement('section');section.className='admin-panel';section.dataset.demoFixtures='true';section.innerHTML='<h3>Demo 測試資料</h3><p class="admin-muted">虛構資料；所有操作僅留在目前瀏覽器。</p><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>項目</th><th>內容</th><th>狀態</th></tr></thead><tbody></tbody></table></div>';panel.prepend(section);}
  const body=section.querySelector('tbody');body.replaceChildren();
  (records[id]||rows).forEach(row=>{const tr=document.createElement('tr');row.forEach(value=>{const td=document.createElement('td');td.textContent=value;tr.append(td);});body.append(tr);});
 });
}
function applyRole(){
 const allowed=access[$('demo-role').value]||[];
 tabs.forEach(t=>{t.hidden=!allowed.includes(t.id);});
 const selected=tabs.find(t=>t.getAttribute('aria-selected')==='true'&&!t.hidden)||tabs.find(t=>!t.hidden);
 if(selected)showPanel(selected.id);
 $('staff-access-gate').hidden=true;
}
document.addEventListener('DOMContentLoaded',()=>{
 const login=$('admin-login'),dashboard=$('admin-dashboard');
 if(login){
  login.querySelectorAll('form').forEach(f=>f.hidden=true);
  const heading=login.querySelector('h2');if(heading)heading.textContent='Demo 工作人員登入';
  const intro=login.querySelector('p');if(intro)intro.textContent='請選擇上方模擬身分，再按下登入進入現行後台介面。此為本機 Demo，不會驗證真實帳號。';
  const form=document.createElement('form');form.className='admin-form';form.innerHTML='<label for="demo-account">測試帳號</label><input id="demo-account" type="text" value="demo@example.test" autocomplete="off"><button class="admin-button" type="submit"><span class="material-icons notranslate" aria-hidden="true">login</span>進入 Demo 後台</button>';
  login.append(form);
  form.addEventListener('submit',event=>{event.preventDefault();login.hidden=true;dashboard.hidden=false;applyRole();renderFixtures();});
 }
 $('demo-role')?.addEventListener('change',applyRole);
 $('demo-reset')?.addEventListener('click',()=>{records=fixtures;persist();renderFixtures();});
 tabs.forEach(tab=>tab.addEventListener('click',()=>showPanel(tab.id)));
});
})();