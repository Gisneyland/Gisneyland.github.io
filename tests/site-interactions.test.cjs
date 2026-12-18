const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');

test('site initialization and permission-gated admin interactions', {
  skip: !process.env.CHROMIUM_BIN && 'Set CHROMIUM_BIN and build Jekyll first to run browser regressions.',
  timeout: 60000
}, async t => {
  const site = path.resolve(__dirname, '../_site');
  await fs.access(path.join(site, 'index.html'));
  const server = http.createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const filename = path.resolve(site, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
    if (!filename.startsWith(`${site}${path.sep}`)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const content = await fs.readFile(filename);
      const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
      response.setHeader('Content-Type', types[path.extname(filename)] || 'application/octet-stream');
      response.end(content);
    } catch {
      response.writeHead(404).end();
    }
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const profileDirectory = path.resolve(__dirname, '../.jekyll-cache', `site-interactions-browser-${process.pid}`);
  await fs.mkdir(profileDirectory, { recursive: true });
  t.after(() => fs.rm(profileDirectory, { recursive: true, force: true, maxRetries: 5 }));
  const browser = spawn(process.env.CHROMIUM_BIN, [
    '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
    '--remote-debugging-port=0', `--user-data-dir=${profileDirectory}`, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(async () => {
    if (browser.exitCode !== null) return;
    const exited = new Promise(resolve => browser.once('exit', resolve));
    browser.kill();
    await exited;
  });
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chromium startup timed out')), 20000);
    let output = '';
    browser.stderr.on('data', data => {
      output += data;
      const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timer); resolve(new URL(match[1]).origin.replace('ws:', 'http:')); }
    });
    browser.once('error', error => { clearTimeout(timer); reject(error); });
    browser.once('exit', code => { clearTimeout(timer); reject(new Error(`Chromium exited: ${code}`)); });
  });
  const targets = await (await fetch(`${endpoint}/json`)).json();
  const socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  t.after(() => socket.close());
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0;
  const pending = new Map();
  const errors = [];
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const callback = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) callback.reject(new Error(message.error.message));
      else callback.resolve(message.result);
    } else if (message.method === 'Runtime.exceptionThrown') {
      errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++sequence, { resolve, reject });
    socket.send(JSON.stringify({ id: sequence, method, params }));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.exception?.description);
    return result.result.value;
  };
  const waitFor = async expression => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await evaluate(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail(`Timed out waiting for ${expression}`);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['https://*'] });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const mode = new URLSearchParams(location.search).get('fixture');
    const profile = {
      user_id: 'fixture-user', nickname: 'Test', approval_status: mode === 'pending' ? 'pending' : 'approved',
      account_role: mode === 'reader' ? 'screener' : 'administrator', permissions: ['questionnaire.read'],
      privacy_consent_at: '2026-10-01', screener_number: 'TEST'
    };
    const user = {
      id: profile.user_id, email: 'test@example.test',
      user_metadata: JSON.parse(sessionStorage.getItem('fixture-metadata-' + mode) || '{}')
    };
    function query(table) {
      const result = {};
      for (const method of ['select', 'eq', 'order', 'range', 'limit', 'is', 'not']) result[method] = () => result;
      result.maybeSingle = async () => ({ data: table.startsWith('site_editor_') ? null : profile, error: null });
      result.then = resolve => resolve({ data: table === 'admin_profiles' ? [profile] : table === 'payment_methods' ? [
        { id: 'cash', label: '現金', enabled: true },
        { id: 'line_pay', label: 'LINE Pay', enabled: true, payment_url: 'https://pay.example.test/checkout?merchant=demo' },
        { id: 'bank_transfer', label: '銀行轉帳', enabled: true, follow_up_type: 'last_five', follow_up_label: '轉帳帳號末五碼' }
      ] : table === 'questionnaire_responses' && mode === 'records' ? [{
        id: 1, status: 'draft', created_at: '2026-12-02T04:00:00Z',
        response_data: { screening_place: '測試地點', screener: '測試人員', nationality: 'TW' }
      }] : [], error: null });
      return result;
    }
    window.supabase = { createClient: () => ({
      auth: {
        getSession: async () => ({ data: { session: mode === 'anonymous' ? null : { user } }, error: null }),
        onAuthStateChange() {},
        updateUser: async ({ data }) => {
          user.user_metadata = { ...user.user_metadata, ...data };
          sessionStorage.setItem('fixture-metadata-' + mode, JSON.stringify(user.user_metadata));
          return { data: { user }, error: null };
        }
      },
      from: query,
      functions: { invoke: async () => ({ error: new Error('Offline fixture') }) }
    }) };
    window.fetch = async () => { throw new Error('External requests disabled in regression tests'); };
  ` });
  const open = async (route, fixture, hash = '') => {
    errors.length = 0;
    await send('Page.navigate', { url: `${origin}${route}?fixture=${fixture}${hash}` });
    await waitFor('document.readyState === "complete"');
  };
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const hidden = id => evaluate(`document.getElementById(${JSON.stringify(id)}).hidden`);

  await t.test('admin favicon and compact icon navigation work before and after login', async () => {
    await open('/admin/', 'anonymous');
    await waitFor('!document.getElementById("admin-login").hidden');
    const favicon = await evaluate('document.querySelector(\'link[rel="icon"]\').getAttribute("href")');
    assert.equal(favicon, '/assets/images/favicon.ico');
    const iconResponse = await fetch(`${origin}${favicon}`);
    assert.equal(iconResponse.ok, true);
    assert.deepEqual(Array.from(new Uint8Array(await iconResponse.arrayBuffer()).slice(0, 4)), [0, 0, 1, 0]);
    assert.equal(await hidden('open-questionnaire-button'), true);
    assert.equal(await hidden('sign-out-button'), true);
    assert.equal(await evaluate('document.getElementById("admin-home-button").title'), '回到首頁');
    await click('#admin-home-button');
    await waitFor('location.pathname === "/"');

    await open('/admin/', 'administrator');
    await waitFor('!document.getElementById("open-questionnaire-button").hidden');
    for (const id of ['admin-home-button', 'open-questionnaire-button', 'sign-out-button']) {
      const state = await evaluate(`(() => {
        const button = document.getElementById(${JSON.stringify(id)});
        const style = getComputedStyle(button);
        const bounds = button.getBoundingClientRect();
        return {
          title: button.title, label: button.getAttribute('aria-label'),
          decoration: style.textDecorationLine, width: bounds.width, height: bounds.height,
          text: [...button.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim()
        };
      })()`);
      assert.ok(state.title);
      assert.equal(state.title, state.label);
      assert.equal(state.decoration, 'none');
      assert.ok(state.width <= 40 && state.height <= 40);
      assert.equal(state.text, '');
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".admin-header-actions")).display'), 'flex');
    assert.ok(await evaluate('document.getElementById("open-questionnaire-button").getBoundingClientRect().width <= 40'));
    await send('Emulation.clearDeviceMetricsOverride');
    assert.deepEqual(errors, []);
  });

  await t.test('public navigation, theme, language and staff login buttons respond', async () => {
    await open('/', 'anonymous');
    await waitFor('document.querySelector(".staff-session-tool").dataset.state === "signed-out"');
    await evaluate('window.scrollTo(0, document.documentElement.scrollHeight)');
    await waitFor('Number(document.querySelector(".bottom-nav").style.getPropertyValue("--reading-progress")) > 0.99');
    await evaluate('window.scrollTo(0, 0)');
    await waitFor('Number(document.querySelector(".bottom-nav").style.getPropertyValue("--reading-progress")) === 0');
    await click('#navigation-more-button');
    assert.equal(await hidden('navigation-more-menu'), false);
    await click('#navigation-more-button');
    assert.equal(await hidden('navigation-more-menu'), true);
    const previousTheme = await evaluate('document.documentElement.dataset.theme');
    await click('#theme-toggle-button');
    assert.notEqual(await evaluate('document.documentElement.dataset.theme'), previousTheme);
    await click('#language-button');
    assert.equal(await hidden('language-menu'), false);
    await click('.language-option[data-language="en"]');
    assert.equal(await evaluate('document.documentElement.lang'), 'en');
    await click('#staff-session-button');
    assert.equal(await hidden('staff-session-menu'), false);
    assert.equal(await hidden('staff-login-form'), false);
    await click('[data-staff-login-mode="otp"]');
    assert.equal(await hidden('staff-login-password-field'), true);
    assert.deepEqual(errors, []);
  });

  await t.test('admin theme reads shared preference, follows OS auto and styles dark panels and buttons', async () => {
    await open('/', 'anonymous');
    await evaluate(`localStorage.setItem('site-mode','dark')`);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await open('/admin/', 'anonymous');
    await waitFor('!document.getElementById("admin-login").hidden');
    assert.equal(await evaluate(`document.documentElement.dataset.mode==='dark'
      &&document.documentElement.dataset.theme==='dark'&&localStorage.getItem('site-mode')==='dark'`), true);
    assert.deepEqual(await evaluate(`(() => {
      const panel=getComputedStyle(document.getElementById('admin-login'));
      const button=getComputedStyle(document.querySelector('#login-form button[type=submit]'));
      return {background:getComputedStyle(document.body).backgroundColor,panel:panel.backgroundColor,
        button:button.backgroundColor,buttonText:button.color};
    })()`), { background:'rgb(23, 32, 43)',panel:'rgb(32, 44, 58)',button:'rgb(132, 209, 197)',buttonText:'rgb(23, 32, 43)' });
    await evaluate(`localStorage.removeItem('site-mode');window.dispatchEvent(new StorageEvent('storage',{key:'site-mode'}))`);
    assert.equal(await evaluate(`document.documentElement.dataset.mode==='auto'
      &&document.documentElement.dataset.theme==='light'`), true);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await waitFor('document.documentElement.dataset.theme === "dark"');
    await click('#theme-toggle-button');
    assert.equal(await evaluate(`localStorage.getItem('site-mode')==='light'
      &&document.documentElement.dataset.mode==='light'&&document.documentElement.dataset.theme==='light'`), true);
    await click('#theme-toggle-button');
    assert.equal(await evaluate(`localStorage.getItem('site-mode')==='dark'
      &&document.documentElement.dataset.mode==='dark'&&document.documentElement.dataset.theme==='dark'`), true);
    await evaluate(`localStorage.setItem('site-mode','dark');window.dispatchEvent(new StorageEvent('storage',{key:'site-mode',newValue:'dark'}))`);
    assert.equal(await evaluate(`document.documentElement.dataset.theme==='dark'&&document.documentElement.dataset.mode==='dark'`), true);
    await evaluate(`localStorage.removeItem('site-mode')`);
    await send('Emulation.setEmulatedMedia', { features: [] });
    assert.deepEqual(errors, []);
  });

  await t.test('news occupies the main service slot and services moves into more on mobile', async () => {
    await open('/', 'anonymous');
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".bottom-nav > a")].map(link => new URL(link.href).pathname)'), [
      '/', '/news/', '/activity/', '/services/'
    ]);
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await click('#navigation-more-button');
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".desktop-services-link")).display'), 'none');
    assert.equal(await evaluate('new URL(document.querySelector(".navigation-more-mobile-link").href).pathname'), '/services/');
    assert.notEqual(await evaluate('getComputedStyle(document.querySelector(".navigation-more-mobile-link")).display'), 'none');
    await send('Emulation.clearDeviceMetricsOverride');
    assert.deepEqual(errors, []);
  });

  await t.test('visual navigation editing stays open with production navbar interactions', async () => {
    await open('/', 'administrator');
    await waitFor('document.getElementById("site-editor-button").hidden === false');
    await click('#site-editor-button');
    await waitFor('document.body.classList.contains("site-editor-editing")');
    assert.equal(await evaluate(`!document.getElementById('site-editor-settings')
      &&!document.getElementById('site-editor-text')&&!document.getElementById('site-editor-node')
      &&document.querySelector('.site-navigation').contains(document.getElementById('site-editor-nav'))`), true);
    await click('#site-editor-nav-toggle');
    await click('#site-editor-nav-more');
    await click('#site-editor-nav-add');
    assert.equal(await hidden('navigation-more-menu'), false);
    assert.ok(await evaluate(`document.getElementById('site-editor-nav').getBoundingClientRect().top>=7`));
    await evaluate(`document.getElementById('site-editor-nav-label').value='Visual more link';
      document.getElementById('site-editor-nav-url').value='/contact/'`);
    await click('#site-editor-nav-apply');
    assert.equal(await hidden('navigation-more-menu'), false);
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('#navigation-more-menu > a')).some(a=>a.textContent==='Visual more link')`), true);
    await click('#navigation-more-menu > a');
    assert.equal(await evaluate(`location.pathname==='/'&&!document.getElementById('site-editor-nav-form').hidden
      &&!document.getElementById('navigation-more-menu').hidden`), true);
    await click('#site-editor-nav-close');
    assert.equal(await hidden('site-editor-nav'), true);
    assert.equal(await hidden('navigation-more-menu'), true);
    await click('#site-editor-close');
    assert.equal(await evaluate(`document.body.classList.contains('site-editor-editing')
      &&document.getElementById('site-editor').hidden&&!document.getElementById('site-editor-nav-toggle').hidden
      &&document.getElementById('site-editor-nav-toggle').getAttribute('aria-label')==='展開編輯面板'`), true);
    await click('#site-editor-nav-toggle');
    assert.equal(await evaluate(`document.body.classList.contains('site-editor-editing')
      &&!document.getElementById('site-editor').hidden
      &&document.getElementById('site-editor-nav-toggle').getAttribute('aria-label')==='編輯全站導覽'`), true);
    await click('#site-editor-button');
    assert.equal(await evaluate(`!document.body.classList.contains('site-editor-editing')
      &&document.getElementById('site-editor').hidden&&document.getElementById('site-editor-nav-toggle').hidden`), true);
    assert.deepEqual(errors, []);
  });

  await t.test('visual button variants override legacy styles and icons and logos have bounded sizing', async () => {
    await open('/', 'anonymous');
    const styles = await evaluate(`(() => {
      const container=document.createElement('div');container.className='site-editor-content-block';
      document.getElementById('main-content').append(container);
      const values={};
      for(const variant of ['primary','secondary','outline','text']){
        const node=document.createElement('a');node.className='btn site-editor-button site-editor-variant-'+variant;
        node.href='/';node.textContent=variant;container.append(node);
        const style=getComputedStyle(node);values[variant]={background:style.backgroundColor,color:style.color,
          display:style.display,minHeight:style.minHeight,border:style.borderTopColor};
      }
      const icon=document.createElement('span');icon.className='material-icons site-editor-icon';icon.textContent='star';container.append(icon);
      const logo=document.createElement('img');logo.className='site-editor-logo';container.append(logo);
      values.iconSize=getComputedStyle(icon).fontSize;values.logoHeight=getComputedStyle(logo).maxHeight;
      container.remove();return values;
    })()`);
    for (const variant of ['primary', 'secondary', 'outline', 'text']) {
      assert.equal(styles[variant].display, 'inline-flex');
      assert.equal(styles[variant].minHeight, '44px');
    }
    assert.notEqual(styles.primary.background, styles.secondary.background);
    assert.notEqual(styles.primary.color, styles.secondary.color);
    assert.equal(styles.outline.background, 'rgba(0, 0, 0, 0)');
    assert.equal(styles.outline.border, styles.outline.color);
    assert.equal(styles.text.background, 'rgba(0, 0, 0, 0)');
    assert.equal(styles.text.border, 'rgba(0, 0, 0, 0)');
    assert.ok(parseFloat(styles.iconSize) >= 30);
    assert.equal(styles.logoHeight, '120px');
    assert.deepEqual(errors, []);
  });

  await t.test('editor command bar, navigation and property controls inherit public light and dark themes', async () => {
    await open('/', 'administrator');
    await waitFor('document.getElementById("site-editor-button").hidden === false');
    await click('#site-editor-button');
    await waitFor('document.body.classList.contains("site-editor-editing")');
    await click('#site-editor-nav-toggle');
    for (const mode of ['light', 'dark']) {
      const result = await evaluate(`(() => {
        document.documentElement.dataset.theme=${JSON.stringify(mode)};
        const reference=document.createElement('div');
        reference.style.cssText='background:var(--surface);color:var(--text);border:1px solid var(--border)';
        document.body.append(reference);
        const expectedStyle=getComputedStyle(reference);
        const expected={background:expectedStyle.backgroundColor,color:expectedStyle.color,border:expectedStyle.borderTopColor};
        reference.style.background='var(--surface-muted)';
        const muted=getComputedStyle(reference).backgroundColor;
        const pane=document.createElement('div');pane.className='site-editor-inline-ui';
        const input=document.createElement('input'),textarea=document.createElement('textarea');
        const select=document.createElement('select'),button=document.createElement('button');
        pane.append(input,textarea,select,button);document.body.append(pane);
        const controls=[document.getElementById('site-editor'),document.getElementById('site-editor-nav'),
          document.getElementById('site-editor-page'),document.getElementById('site-editor-nav-label'),
          document.getElementById('site-editor-nav-icon'),document.getElementById('site-editor-nav-src'),
          document.getElementById('site-editor-nav-alt'),
          document.getElementById('site-editor-reopen'),pane,input,textarea].map(node=>{const style=getComputedStyle(node);return {background:style.backgroundColor,color:style.color,border:style.borderTopColor}});
        const mutedControls=[select,button,document.getElementById('site-editor-mode-save'),
          document.getElementById('site-editor-status')].map(node=>{const style=getComputedStyle(node);return {background:style.backgroundColor,color:style.color}});
        reference.remove();pane.remove();return {expected,muted,controls,mutedControls};
      })()`);
      for (const actual of result.controls) assert.deepEqual(actual, result.expected, mode);
      for (const actual of result.mutedControls) {
        assert.equal(actual.background, result.muted, mode);
        assert.equal(actual.color, result.expected.color, mode);
      }
    }
    await click('#site-editor-close');
    assert.deepEqual(errors, []);
  });

  await t.test('draft contact validation selects and focuses the invalid input', async () => {
    await open('/hiva/', 'anonymous');
    assert.deepEqual(await evaluate(`(() => {
      const step = document.getElementById('profile-review-message');
      for (let parent = step; parent; parent = parent.parentElement) parent.hidden = false;
      const type = step.querySelector('#draft-contact-list select');
      type.value = 'email';
      type.dispatchEvent(new Event('change', { bubbles: true }));
      const input = step.querySelector('#draft-contact-list input');
      input.value = 'invalid-email';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const invalid = step.querySelector(':invalid');
      const valid = invalid.reportValidity();
      return { selectsInput: invalid === input, valid, focused: document.activeElement === input };
    })()`), { selectsInput: true, valid: false, focused: true });
    assert.deepEqual(errors, []);
  });

  await t.test('questionnaire restores bound screener, interpretation, referral and photo controls', async () => {
    await open('/hiva/', 'administrator');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#questionnaire-form > .card')].map(card=>card.hidden)`), [false, true, true, true]);
    const submitStates = await evaluate(`(() => {
      setPageLanguage('zh-TW');
      const button=document.querySelector('#screener-panel button[type=submit]');
      const read=()=>({text:button.firstChild.textContent.trim(),icon:button.querySelector('.material-icons').textContent,
        disabled:button.disabled,busy:button.getAttribute('aria-busy')});
      setQuestionnaireSubmitState(button,'sending');const sending=read();
      setQuestionnaireSubmitState(button,'success');const success=read();
      setQuestionnaireSubmitState(button,'error');const error=read();
      setQuestionnaireSubmitState(button,'idle');return {sending,success,error,idle:read()};
    })()`);
    assert.deepEqual(submitStates, {
      sending:{text:'資料傳送中…',icon:'hourglass_top',disabled:true,busy:'true'},
      success:{text:'問卷已送出，謝謝填答',icon:'check_circle',disabled:true,busy:'false'},
      error:{text:'送出失敗，點此重試',icon:'refresh',disabled:false,busy:'false'},
      idle:{text:'送出問卷',icon:'send',disabled:false,busy:'false'}
    });
    await waitFor('document.getElementById("screener").dataset.bindingReady === "true"');
    assert.equal(await evaluate('document.getElementById("screener").value'), 'TEST');
    assert.equal(await evaluate('document.getElementById("screener").readOnly'), false);
    await evaluate(`document.getElementById('screener').value='TEST-ALT'`);
    assert.equal(await evaluate('document.getElementById("screener").value'), 'TEST-ALT');
    assert.equal(await evaluate('document.getElementById("screening_place").value'), '');

    await evaluate(`document.dispatchEvent(new CustomEvent('site-language-change',{detail:{language:'zh-TW'}}))`);
    assert.equal(await evaluate(`document.querySelector('#nationality-options input[value="TW"]').checked`), true);
    await evaluate(`{
      document.querySelector('#nationality-options input[value="TW"]').checked=false;
      const manual=document.querySelector('#nationality-options input[value="JP"]');manual.checked=true;
      manual.dispatchEvent(new Event('change',{bubbles:true}));
      document.dispatchEvent(new CustomEvent('site-language-change',{detail:{language:'id'}}));
    }`);
    assert.equal(await evaluate(`document.querySelector('#nationality-options input[value="JP"]').checked
      &&!document.querySelector('#nationality-options input[value="ID"]').checked`), true);

    await evaluate(`{
      const nickname=document.getElementById('nickname');nickname.value='Questionnaire test';
      nickname.closest('.question-step').querySelector('[data-question-next]').click();
      const privacy=document.querySelector('.privacy-copy');privacy.scrollTop=privacy.scrollHeight;
      privacy.dispatchEvent(new Event('scroll'));
      document.querySelectorAll('.consent-options input[required]').forEach(input=>{
        input.checked=true;input.dispatchEvent(new Event('change',{bubbles:true}));
      });
    }`);
    const screeningDate = await evaluate(`(() => {
      const frequency=document.getElementById('frequency_screening');frequency.value='1';
      frequency.dispatchEvent(new Event('input',{bubbles:true}));
      const date=document.getElementById('last_screening_at');
      document.querySelector('.frequency-question [data-question-next]').click();
      return {required:date.required,invalid:!date.checkValidity()};
    })()`);
    assert.deepEqual(screeningDate, { required: true, invalid: true });
    await evaluate(`{
      const date=document.getElementById('last_screening_at');date.value='2025-01';
      date.dispatchEvent(new Event('change',{bubbles:true}));
    }`);
    assert.equal(await evaluate(`!document.querySelector('[name="frequency_sex"]').closest('.question-group').hidden`), true);
    await click('input[name="frequency_sex"][value="no"]');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#questionnaire-form > .card')].map(card=>card.hidden)`), [true, false, true, true]);
    assert.equal(await evaluate(`!document.querySelector('[name="usage_drug"]').closest('.question-group').hidden
      &&document.querySelectorAll('.sex-dependent-question:not([hidden])').length===0`), true);
    assert.deepEqual(await evaluate(`(()=>{
      const data=collectFormData(document.getElementById('questionnaire-form'));
      return ['frequency_condom','frequency_closed_relationship','closed_relationship_aids',
        'frequency_alcohol','frequency_drug','frequency_online_dating','frequency_public_dating',
        'frequency_sex_service','frequency_sex_consumption'].map(name=>data[name]);
    })()`), Array(9).fill('一年內沒有發生性行為'));
    await evaluate(`document.querySelector('[name="usage_drug"]').closest('.question-group').querySelector('[data-question-back]').click()`);
    await click('input[name="frequency_sex"][value="yes"]');
    assert.equal(await evaluate(`!document.querySelector('[name="frequency_condom"]').closest('.question-group').hidden`), true);

    await click('#screening-kit-picker summary');
    await click('#screening-kit-picker input[value="hiv_3_months"]');
    await click('#screening-kit-picker input[value="hiv_positive"]');
    assert.equal(await hidden('hiv-positive-referral'), false);
    assert.equal(await evaluate('document.querySelector(".screening-photo-field[data-photo-kind=hiv]").hidden'), false);
    const contacts = await evaluate('document.getElementById("hiv-contact-list").children.length');
    await click('#hiv-contact-add');
    assert.equal(await evaluate('document.getElementById("hiv-contact-list").children.length'), contacts + 1);
    await click('#screening-kit-picker input[value="hiv_negative"]');
    assert.equal(await hidden('hiv-positive-referral'), true);
    assert.equal(await evaluate('document.querySelector("input[value=hiv_positive]").checked'), false);
    await click('#screening-kit-picker input[value="hiv_1_month"]');
    await click('#screening-kit-picker input[value="syphilis_1_month"]');
    assert.equal(await evaluate('document.querySelector("input[value=hiv_3_months]").checked'), false);
    assert.equal(await evaluate('screeningKitPicker.getResult("hiv")'), '');
    await click('#screening-kit-picker input[value="hiv_negative"]');
    await click('#screening-kit-picker input[value="syphilis_positive"]');
    assert.equal(await evaluate('document.querySelector(".screening-photo-field[data-photo-kind=syphilis]").hidden'), false);
    await waitFor('document.querySelector("#screening-kit-picker option[value=bank_transfer]") !== null');
    const checkout = await evaluate(`(() => {
      const panel = screeningKitPicker.getPanel('syphilis');
      const method = panel.querySelector('select');
      const link = panel.querySelector('.screening-kit-payment-link');
      method.value = 'line_pay';
      method.dispatchEvent(new Event('change', { bubbles: true }));
      const record = {};
      screeningKitPicker.collect(record);
      const checkout = { hidden: link.hidden, href: link.href, target: link.target, rel: link.rel,
        storedUrl: 'payment_url' in record.screening_donations.syphilis };
      method.value = 'cash';
      method.dispatchEvent(new Event('change', { bubbles: true }));
      const cash = panel.querySelector('a[href$="#cash-ledger"]');
      return { ...checkout, hiddenAfterChange: link.hidden, cleared: !link.hasAttribute('href'),
        cashHref: cash.getAttribute('href'), cashVisible: !cash.hidden, cashRel: cash.rel };
    })()`);
    assert.deepEqual(checkout, {
      hidden: false, href: 'https://pay.example.test/checkout?merchant=demo', target: '_blank', rel: 'noopener noreferrer',
      storedUrl: false, hiddenAfterChange: true, cleared: true,
      cashHref: '/admin/#cash-ledger', cashVisible: true, cashRel: 'noopener noreferrer'
    });
    const recorded = await evaluate(`(() => {
      const panel = screeningKitPicker.getPanel('syphilis');
      const method = panel.querySelector('select');
      method.value = 'bank_transfer';
      method.dispatchEvent(new Event('change', { bubbles: true }));
      const followUp = panel.querySelector('input[pattern]');
      followUp.value = '123';
      if (followUp.checkValidity()) throw new Error('Expected five digit validation');
      followUp.value = '01234';
      const record = {};
      screeningKitPicker.collect(record);
      return record;
    })()`);
    assert.deepEqual(recorded, {
      screening_interpretation: ['hiv_negative', 'syphilis_positive'], hiv_window_period: '1_month',
      screening_donations: { syphilis: {
        amount: 200, method_id: 'bank_transfer', method_label: '銀行轉帳',
        follow_up_label: '轉帳帳號末五碼', follow_up_type: 'last_five', follow_up_answer: '01234'
      } }
    });
    await click('#screening-kit-picker input[value="syphilis_1_month"]');
    assert.equal(await evaluate('(() => { const record = {}; screeningKitPicker.collect(record); return "screening_donations" in record; })()'), false);
    assert.deepEqual(errors, []);
  });

  await t.test('verified checkout stays pending until the server confirms payment', async () => {
    await open('/hiva/', 'administrator');
    const orderId = 'b0fcb126-e921-440a-98bd-294d7cb9d42a';
    const checkoutUrl = 'https://sandbox-web-pay.line.me/web/payment';
    await evaluate(`(() => {
      window.paymentCalls = [];
      window.questionnaireSupabase.functions.invoke = async (name, options) => {
        paymentCalls.push([name, options.body]);
        return { data: paymentCalls.length === 1
          ? { checkout_url: ${JSON.stringify(checkoutUrl)} }
          : { status: 'confirmed' }, error: null };
      };
      renderQuestionnairePaymentOrders([{ id: ${JSON.stringify(orderId)}, kind: 'hiv', method_label: 'LINE Pay', amount: 200 }]);
    })()`);
    const panel = '#questionnaire-payment-orders';
    assert.equal(await hidden('questionnaire-payment-orders'), false);
    await click(`${panel} button`);
    await waitFor(`!document.querySelector('${panel} a').hidden`);
    assert.equal(await evaluate(`document.querySelector('${panel} a').href`), checkoutUrl);
    assert.match(await evaluate(`document.querySelector('${panel} [role=status]').textContent`), /尚未確認/);
    await click(`${panel} button`);
    await waitFor(`document.querySelector('${panel} button').hidden`);
    assert.match(await evaluate(`document.querySelector('${panel} [role=status]').textContent`), /已確認付款成功/);
    assert.deepEqual(await evaluate('paymentCalls'), [
      ['screening-payments', { order_id: orderId }],
      ['screening-payments', { order_id: orderId, action: 'status' }]
    ]);
  });

  await t.test('screening result choices translate without replacing their inputs', async () => {
    await open('/hiva/', 'administrator');
    await evaluate(`setPageLanguage('en')`);
    await waitFor(`document.documentElement.dataset.contentLanguage === 'en'`);
    const choices = await evaluate(`Array.from(document.querySelectorAll('#screening-kit-picker input[type=radio]'))
      .map(input => ({ value: input.value, text: input.parentElement.querySelector('span').textContent }))`);
    assert.deepEqual(choices, [
      { value: 'hiv_negative', text: 'HIV negative' },
      { value: 'hiv_positive', text: 'HIV positive' },
      { value: 'syphilis_negative', text: 'Syphilis negative' },
      { value: 'syphilis_positive', text: 'Syphilis positive' }
    ]);
  });

  await t.test('questionnaire compresses a large noisy image using the actual browser JPEG encoder', async () => {
    await open('/hiva/', 'administrator');
    const result = await evaluate(`(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 2400;
      canvas.height = 1800;
      const context = canvas.getContext('2d');
      const image = context.createImageData(canvas.width, canvas.height);
      let seed = 12345;
      for (let i = 0; i < image.data.length; i += 4) {
        for (let channel = 0; channel < 3; channel += 1) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          image.data[i + channel] = seed >>> 24;
        }
        image.data[i + 3] = 255;
      }
      context.putImageData(image, 0, 0);
      const original = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const compressed = await window.ScreeningPhoto.compress(original);
      const decoded = await createImageBitmap(compressed);
      const result = {
        originalBytes: original.size, bytes: compressed.size, type: compressed.type,
        width: decoded.width, height: decoded.height
      };
      decoded.close();
      return result;
    })()`);
    assert.ok(result.originalBytes > 2_500_000);
    assert.ok(result.bytes > 0 && result.bytes <= 500_000);
    assert.equal(result.type, 'image/jpeg');
    assert.ok(result.width <= 1280);
    assert.equal(result.width / result.height, 4 / 3);
    assert.deepEqual(errors, []);
  });

  await t.test('administrator sees content, staff management and editable screening rules', async () => {
    await open('/admin/', 'administrator');
    await waitFor('!document.getElementById("admin-tab-content").hidden');
    assert.deepEqual(errors, []);
    assert.equal(await hidden('staff-management'), false);
    await click('#admin-tab-settings');
    await click('#add-screening-plan-rule');
    assert.equal(await evaluate('document.getElementById("screening-plan-rules").children.length'), 2);
    assert.equal(await evaluate('document.querySelector(".screening-plan-rule-number")'), null);
    await click('.screening-plan-rule-collapse');
    assert.match(await evaluate('document.querySelector(".screening-plan-rule-summary").textContent'), /每週/);
    await click('#admin-tab-content');
    await click('#new-site-content-button');
    assert.equal(await evaluate('document.getElementById("site-content-editor").open'), true);
    await click('#close-site-content-editor');
    assert.equal(await evaluate('document.getElementById("site-content-editor").open'), false);
    assert.deepEqual(errors, []);
  });

  await t.test('screener can delete the last rule, save an empty schedule and add rules again after reload', async () => {
    await open('/admin/', 'reader');
    await waitFor('!document.getElementById("admin-dashboard").hidden');
    await click('#admin-tab-settings');
    assert.equal(await evaluate('document.querySelectorAll(".screening-plan-rule").length'), 1);
    await click('.screening-plan-rule-remove');
    assert.equal(await evaluate('document.querySelectorAll(".screening-plan-rule").length'), 0);
    await click('#save-screening-plan');
    await waitFor('document.getElementById("screening-plan-status").textContent.includes("沒有固定篩檢排程")');
    assert.deepEqual(await evaluate('JSON.parse(sessionStorage.getItem("fixture-metadata-reader")).screening_preferences'), {
      version: 2, rules: []
    });
    await open('/admin/', 'reader');
    await waitFor('!document.getElementById("admin-dashboard").hidden');
    await click('#admin-tab-settings');
    assert.equal(await evaluate('document.querySelectorAll(".screening-plan-rule").length'), 0);
    assert.match(await evaluate('document.getElementById("screening-plan-next").textContent'), /尚未設定有效排程/);
    await click('#add-screening-plan-rule');
    assert.equal(await evaluate('document.querySelectorAll(".screening-plan-rule").length'), 1);
    assert.deepEqual(errors, []);
  });

  await t.test('screening and event searches use fallback results and save selected coordinates', async () => {
    await open('/admin/', 'administrator');
    await waitFor('!document.getElementById("admin-tab-content").hidden');
    await evaluate(`(() => {
      const originalFetch = window.fetch;
      window.placeSearchCalls = [];
      window.fetch = async (url, options) => {
        const parsed = new URL(url);
        if (!['photon.komoot.io', 'nominatim.openstreetmap.org'].includes(parsed.hostname)) return originalFetch(url, options);
        window.placeSearchCalls.push(url);
        if (parsed.hostname === 'photon.komoot.io') return { ok: false };
        return { ok: true, json: async () => [{ lat: '24.8', lon: '120.97', name: '測試地點', display_name: '測試地點，新竹市' }] };
      };
    })()`);
    await click('#admin-tab-settings');
    await evaluate(`(() => {
      const input = document.querySelector('.screening-plan-rule-place');
      input.value = '測試地點';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await waitFor('document.querySelector(".screening-plan-place-option")?.textContent === "測試地點，新竹市"');
    await click('.screening-plan-place-option');
    await click('.screening-plan-rule-weekly input[value="1"]');
    await click('#save-screening-plan');
    await waitFor('document.getElementById("screening-plan-status").textContent.includes("已儲存 1 筆")');
    assert.deepEqual(await evaluate('JSON.parse(sessionStorage.getItem("fixture-metadata-administrator")).screening_preferences.rules[0].place.coordinates'), [120.97, 24.8]);
    await click('#admin-tab-content');
    await click('#new-site-content-button');
    await evaluate(`(() => {
      const type = document.getElementById('site-content-type');
      type.value = 'event';
      type.dispatchEvent(new Event('change'));
      document.getElementById('site-content-location').value = '測試地點';
    })()`);
    await click('#event-location-search');
    await waitFor('!document.getElementById("event-location-results").hidden');
    await evaluate(`(() => {
      const select = document.getElementById('event-location-results');
      select.value = '0';
      select.dispatchEvent(new Event('change'));
    })()`);
    assert.equal(await evaluate('document.getElementById("site-content-location").value'), '測試地點，新竹市');
    assert.equal(await evaluate('document.getElementById("event-location-latitude").value'), '24.800000');
    assert.equal(await evaluate('document.getElementById("event-location-longitude").value'), '120.970000');
    assert.equal(await evaluate('window.placeSearchCalls.length'), 4);
    assert.deepEqual(errors, []);
  });

  await t.test('scheduling information stays hidden until opened and closes through every dismissal control', async () => {
    await open('/admin/', 'administrator');
    await waitFor('!document.getElementById("admin-tab-content").hidden');
    await click('#admin-tab-settings');
    const dialogState = () => evaluate(`(() => {
      const dialog = document.getElementById('screening-plan-info-dialog');
      return { open: dialog.open, display: getComputedStyle(dialog).display, visible: dialog.getClientRects().length > 0 };
    })()`);
    const closedState = { open: false, display: 'none', visible: false };
    assert.deepEqual(await dialogState(), closedState);
    for (const selector of [
      '#screening-plan-info-dialog .dialog-header [data-close-screening-plan-info]',
      '#screening-plan-info-dialog > [data-close-screening-plan-info]'
    ]) {
      await click('#screening-plan-info-button');
      assert.deepEqual(await dialogState(), { open: true, display: 'grid', visible: true });
      await click(selector);
      assert.deepEqual(await dialogState(), closedState);
    }
    await click('#screening-plan-info-button');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await waitFor('!document.getElementById("screening-plan-info-dialog").open');
    assert.deepEqual(await dialogState(), closedState);
    await click('#screening-plan-info-button');
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 1, y: 1, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 1, y: 1, button: 'left', clickCount: 1 });
    assert.deepEqual(await dialogState(), closedState);
    assert.deepEqual(errors, []);
  });

  await t.test('mobile records show task counts, preserve dates and open details without horizontal scrolling', async () => {
    await open('/admin/', 'records');
    await waitFor('document.querySelector("#responses-body .records-details")');
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 1, mobile: true });
    try {
      const result = await evaluate(`(() => {
        const start = document.getElementById('records-date-start');
        start.value = '2026-12-02';
        start.dispatchEvent(new Event('change', { bubbles: true }));
        const draft = document.querySelector('[data-records-quick-filter="draft"]');
        draft.click();
        const table = document.querySelector('.records-table');
        const wrap = table.parentElement;
        const details = table.querySelector('.records-details');
        const visible = details.getBoundingClientRect().right <= wrap.getBoundingClientRect().right;
        details.click();
        return { count: draft.querySelector('.filter-count-badge').textContent, pressed: draft.getAttribute('aria-pressed'),
          start: start.value, fits: wrap.scrollWidth <= wrap.clientWidth, visible,
          wideColumn: getComputedStyle(table.querySelector('.records-wide-column')).display,
          dialog: document.querySelector('#response-dialog').open };
      })()`);
      assert.deepEqual(result, { count: '1', pressed: 'true', start: '2026-12-02',
        fits: true, visible: true, wideColumn: 'none', dialog: true });
      assert.deepEqual(errors, []);
    } finally {
      await send('Emulation.clearDeviceMetricsOverride');
    }
  });

  await t.test('cash shortcut lands in payments without exposing management to screeners', async () => {
    await open('/admin/', 'reader', '#cash-ledger');
    await waitFor('!document.getElementById("admin-panel-payments").hidden && !document.getElementById("cash-ledger").hidden');
    assert.equal(await hidden('cash-ledger-review'), true);
    assert.equal(await hidden('payment-order-lookup'), true);
    assert.equal(await hidden('payment-method-settings'), true);
    assert.equal(await evaluate('document.querySelector("#cash-ledger-entry input[name=amount]").value'), '');
    await open('/admin/', 'administrator', '#cash-ledger');
    await waitFor('!document.getElementById("admin-panel-payments").hidden && !document.getElementById("cash-ledger-review").hidden');
    assert.equal(await hidden('payment-order-lookup'), false);
    assert.equal(await hidden('admin-panel-settings'), true);
    await click('#admin-tab-settings');
    assert.equal(await hidden('admin-panel-payments'), true);
    assert.equal(await hidden('payment-method-settings'), false);
    await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 1, mobile: true });
    try {
      assert.equal(await evaluate(`(() => {
        const tabs = document.querySelector('.admin-tabs');
        return tabs.clientWidth > 0 && tabs.scrollWidth <= tabs.clientWidth &&
          getComputedStyle(document.querySelector('#admin-tab-finance .admin-tab-label')).display !== 'none' &&
          getComputedStyle(document.querySelector('#admin-panel-settings')).gridTemplateColumns.split(' ').length === 1;
      })()`), true);
    } finally {
      await send('Emulation.clearDeviceMetricsOverride');
    }
    assert.deepEqual(errors, []);
  });

  await t.test('restricted and pending staff do not gain management access', async () => {
    await open('/admin/', 'reader');
    await waitFor('!document.getElementById("admin-dashboard").hidden');
    assert.equal(await hidden('admin-tab-content'), true);
    assert.equal(await hidden('staff-management'), true);
    assert.equal(await hidden('admin-tab-questionnaire'), false);
    assert.deepEqual(errors, []);
    await open('/admin/', 'pending', '#cash-ledger');
    await waitFor('!document.getElementById("staff-access-gate").hidden');
    for (const id of ['admin-tab-questionnaire', 'admin-tab-content', 'admin-tab-finance', 'admin-subtab-payments', 'admin-tab-settings', 'staff-management']) {
      assert.equal(await hidden(id), true);
    }
    assert.deepEqual(errors, []);
  });
});
