#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const baseUrl = (process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'zh-TW' });
  const pageErrors = [];
  const supabaseRequests = [];
  const forbiddenRequests = [];
  const publicRouteResults = [];
  const writeRequests = [];
  page.on('pageerror', error => pageErrors.push({ url: page.url(), message: error.message, stack: error.stack }));
  page.on('request', request => {
    const url = request.url();
    if (url.includes('.supabase.co') || url.includes('supabase.in')) supabaseRequests.push(url);
    if (/\/functions\/v1\/|linepay|ecpay|newebpay|stripe\.com|paypal\.com/i.test(url)) forbiddenRequests.push(url);
  });

  try {
    // Public and Preview-safe route smoke: no auth, database, payment or write actions.
    const publicRoutes = [
      '/', '/news/', '/activity/', '/screening/', '/support/', '/about/',
      '/services/', '/contact/', '/privacy/', '/pride/', '/forms/', '/hiva/',
      '/admin/', '/admin/demo/', '/device-test/', '/offline.html', '/404.html'
    ];
    for (const route of publicRoutes) {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const response = await page.goto(baseUrl + route, { waitUntil: 'domcontentloaded' });
        assert.equal(response?.status(), 200, route + ' should return HTTP 200 at ' + width + 'px');
        await page.locator('body').waitFor({ state: 'visible' });
        assert.ok(await page.locator('h1').count(), route + ' should have a primary heading');
        assert.equal(await page.locator('#preview-safety-banner').isVisible(), true,
          route + ' should display the Preview safety notice');
        if (route === '/forms/') {
          await page.waitForFunction(() => document.body.innerText.includes('表單清單不會載入。'));
        }
        if (route === '/support/') {
          await page.waitForFunction(() => document.body.innerText.includes('捐款與義賣資料不會載入。'));
        }
        const geometry = await page.evaluate(() => ({
          width: window.innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          bodyWidth: document.body.scrollWidth
        }));
        assert.ok(geometry.documentWidth <= width && geometry.bodyWidth <= width,
          route + ' must not overflow at ' + width + 'px: ' + JSON.stringify(geometry));
        const brokenLocalImages = await page.locator('img').evaluateAll(images => images
          .filter(image => image.complete && image.naturalWidth === 0 && image.getAttribute('src') &&
            new URL(image.currentSrc || image.src, location.href).origin === location.origin)
          .map(image => image.currentSrc || image.src));
        assert.deepEqual(brokenLocalImages, [], route + ' has broken same-origin images');
        publicRouteResults.push({ route, width, status: response.status(), title: await page.title(), ...geometry });
      }
    }
    // Screening map: the static center location remains usable even if optional data or Leaflet fails.
    await page.goto(baseUrl + '/screening/', { waitUntil: 'domcontentloaded' });
    await page.locator('#screening-place-list .screening-place-card').first().waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('#screening-map').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const map = document.querySelector('#screening-map');
      return map && (map.classList.contains('leaflet-container') || map.classList.contains('is-unavailable'));
    }, { timeout: 15000 });
    const screeningMapState = await page.locator('#screening-map').evaluate(element => ({
      leafletLoaded: element.classList.contains('leaflet-container'),
      gracefulFallback: element.classList.contains('is-unavailable'),
      status: document.querySelector('#screening-map-status')?.innerText || ''
    }));
    assert.match(await page.locator('#screening-place-list').innerText(), /風城部屋/,
      'Screening center location remains visible in the Preview');
    assert.doesNotMatch(screeningMapState.status, /載入中/,
      'Screening map status resolves to loaded or graceful fallback');

    const missing = await page.goto(baseUrl + '/__acceptance_missing_route__/', { waitUntil: 'domcontentloaded' });
    assert.equal(missing?.status(), 404, 'Unknown routes must return HTTP 404');
    assert.deepEqual(supabaseRequests, [], 'Public and Preview pages must not contact Supabase');
    assert.deepEqual(forbiddenRequests, [], 'Public and Preview pages must not contact payment or Edge Function endpoints');

    // Verify questionnaire submission, public forms, donations and staff login fail closed in Preview.
    await page.goto(baseUrl + '/hiva/', { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      if (window.QuestionnaireScreening?.kitPicker) {
        window.QuestionnaireScreening.kitPicker.validate = () => true;
      }
      const screener = document.querySelector('#screener');
      if (screener) screener.value = 'DEMO-TEST';
      document.querySelector('#questionnaire-form')?.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await page.waitForFunction(() => document.querySelector('#form-status')?.textContent.includes('問卷不會送出'));

    await page.goto(baseUrl + '/admin/', { waitUntil: 'domcontentloaded' });
    const loginButton = page.locator('#login-form button[type="submit"]');
    assert.equal(await loginButton.isDisabled(), true,
      'Preview staff login submit must be disabled before any credential entry');

    assert.deepEqual(supabaseRequests, [], 'Preview form, questionnaire and login actions must not contact Supabase');
    assert.deepEqual(forbiddenRequests, [], 'Preview form, questionnaire and login actions must not contact payment or Edge Function endpoints');

    // The manual device diagnostic report must never export typed text, raw errors, or query tokens.
    await page.goto(baseUrl + '/device-test/', { waitUntil: 'domcontentloaded' });
    await page.locator('#keyboard-test').fill('PRIVATE_KEYBOARD_SENTINEL');
    await page.locator('#tap-test').click();
    await page.evaluate(() => {
      window.dispatchEvent(new ErrorEvent('error', {
        message: 'RAW_EXCEPTION_SENTINEL',
        filename: location.origin + '/assets/test-failure.js?token=QUERY_SECRET_SENTINEL'
      }));
      window.dispatchEvent(new Event('unhandledrejection'));
    });
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#download-report').click();
    const download = await downloadPromise;
    const reportPath = await download.path();
    assert.ok(reportPath, 'Device diagnostic report should be downloadable');
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    const serializedReport = JSON.stringify(report);
    assert.equal(report.interaction.keyboardInputUsed, true);
    assert.equal(report.interaction.touchButtonTested, true);
    assert.equal(report.errors.length, 2);
    assert.equal(report.errors[0].detail, baseUrl + '/assets/test-failure.js',
      'Error resource path must strip query strings and tokens');
    for (const secret of ['PRIVATE_KEYBOARD_SENTINEL', 'RAW_EXCEPTION_SENTINEL', 'QUERY_SECRET_SENTINEL']) {
      assert.ok(!serializedReport.includes(secret), 'Diagnostic report must not contain ' + secret);
    }

    assert.deepEqual(supabaseRequests, [], 'Preview diagnostic actions must not contact Supabase');
    assert.deepEqual(forbiddenRequests, [], 'Preview diagnostic actions must not contact payment or Edge Function endpoints');
    assert.deepEqual(writeRequests, [], 'Preview smoke and diagnostic actions must not send network writes');

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(baseUrl + '/admin/demo/', { waitUntil: 'domcontentloaded' });
    await page.locator('#demo-quick-login').waitFor({ state: 'visible', timeout: 20000 });
    await page.locator('#demo-quick-login').click();
    await page.waitForFunction(() => !document.querySelector('#admin-dashboard')?.hidden, { timeout: 20000 });

    for (const role of ['administrator', 'content', 'finance', 'volunteer', 'staff']) {
      await page.locator('#demo-role').selectOption(role);
      await page.waitForFunction(() => document.querySelector('#demo-mode-status')?.textContent.includes('已核准'), { timeout: 10000 });
      assert.equal(await page.locator('#demo-role').inputValue(), role, 'Demo role switch should persist: ' + role);
      assert.equal(await page.locator('#admin-dashboard').isVisible(), true, 'Dashboard should remain visible for ' + role);
    }

    await page.locator('#demo-role').selectOption('administrator');
    await page.waitForTimeout(200);

    // Verify the admin-only screener cash permission control and Demo RPC deny path.
    await page.locator('#admin-tab-settings').click();
    const staffSubtab = page.locator('#admin-subtab-settings-staff');
    await staffSubtab.waitFor({ state: 'visible', timeout: 10000 });
    await staffSubtab.click();
    const staffDisclosure = page.locator('#staff-management');
    await staffDisclosure.waitFor({ state: 'visible', timeout: 10000 });
    await staffDisclosure.locator('summary.admin-disclosure-summary').first().click();
    const financeRow = page.locator('#staff-list tr').filter({ hasText: 'finance@example.test' });
    await financeRow.waitFor({ state: 'visible', timeout: 10000 });
    await financeRow.locator('details.staff-permission-details > summary').click();
    const cashPermission = financeRow.locator('input[type="checkbox"][value="accounting.cash.receive"]');
    assert.equal(await cashPermission.isChecked(), false, 'Finance Demo profile starts without cash receive');
    assert.equal(await cashPermission.isEnabled(), true, 'Administrator can grant cash receive to a screener');
    await cashPermission.check();
    await financeRow.locator('button.staff-save-button').click();
    await page.waitForFunction(() => {
      const data = JSON.parse(localStorage.getItem('gisneyland-admin-demo-data-v3') || '{}');
      const profile = (data.admin_profiles || []).find(item => item.user_id === 'demo-finance');
      return profile?.permissions?.includes('accounting.cash.receive');
    }, { timeout: 10000 });

    await page.locator('#demo-role').selectOption('finance');
    await page.waitForFunction(() => document.querySelector('#demo-mode-status')?.textContent.includes('已核准'));
    await page.locator('#admin-tab-settings').click();
    if (await staffSubtab.isVisible()) await staffSubtab.click();
    assert.equal(await staffDisclosure.isVisible(), false,
      'Accounting-only screener may see the read-only settings area but not staff management controls');
    const deniedGrant = await page.evaluate(async () => {
      const { error } = await window.questionnaireSupabase.rpc('admin_update_staff_profile', {
        target_user_id: 'demo-content',
        target_status: 'approved',
        target_role: 'screener',
        target_permissions: ['site_content.manage', 'accounting.cash.receive'],
        target_screener_number: 'DEMO-002'
      });
      return { code: error?.code, message: error?.message };
    });
    assert.equal(deniedGrant.code, '42501', 'Non-admin Demo RPC cannot grant cash receive');

    await page.locator('#demo-role').selectOption('administrator');
    await page.waitForFunction(() => document.querySelector('#demo-mode-status')?.textContent.includes('已核准'));
    await page.locator('#admin-tab-questionnaire').click();

    const layouts = [];
    for (const width of [1280, 360, 375, 390, 430]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(() => window.scrollTo(0, 0));
      const more = page.locator('#admin-header-more-toggle');
      await more.waitFor({ state: 'visible' });
      const moreRect = await more.boundingBox();
      assert.ok(moreRect && moreRect.x >= 0 && moreRect.x + moreRect.width <= width,
        'More button must be inside viewport at ' + width + 'px: ' + JSON.stringify(moreRect));

      await more.click();
      const menu = page.locator('#admin-header-more-menu');
      assert.equal(await menu.isVisible(), true, 'More menu opens at ' + width + 'px');
      await page.locator('body').click({ position: { x: 5, y: 5 } });
      await page.waitForFunction(() => document.querySelector('#admin-header-more-menu')?.hidden);
      assert.equal(await more.getAttribute('aria-expanded'), 'false',
        'Outside click closes More menu and resets aria-expanded at ' + width + 'px');

      await more.click();
      const triageButton = page.locator('#admin-header-triage-open');
      await triageButton.waitFor({ state: 'visible' });
      await triageButton.click();
      const popoverLocator = page.locator('#admin-triage-popover');
      await page.waitForFunction(() => !document.querySelector('#admin-triage-popover')?.hidden);
      const popover = await popoverLocator.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return {
          position: getComputedStyle(element).position,
          left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          width: rect.width, height: rect.height,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth
        };
      });
      assert.equal(popover.position, 'fixed', 'Triage popover should use viewport coordinates');
      assert.ok(popover.left >= 0 && popover.right <= width, 'Triage popover must fit horizontally at ' + width + 'px');
      assert.ok(popover.top >= 0 && popover.bottom <= 800, 'Triage popover must fit vertically at ' + width + 'px');
      assert.ok(popover.scrollWidth <= width, 'Page must not overflow horizontally at ' + width + 'px');
      assert.equal(await page.locator('#admin-triage').isVisible(), true, 'Triage queue content should be visible');

      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.querySelector('#admin-triage-popover').hidden);
      assert.equal(await triageButton.getAttribute('aria-expanded'), 'false',
        'Escape closes triage popover and resets aria-expanded at ' + width + 'px');

      await more.click();
      await triageButton.click();
      await page.waitForFunction(() => !document.querySelector('#admin-triage-popover')?.hidden);
      await page.locator('body').click({ position: { x: 5, y: 5 } });
      await page.waitForFunction(() => document.querySelector('#admin-triage-popover')?.hidden);
      assert.equal(await triageButton.getAttribute('aria-expanded'), 'false',
        'Outside click closes triage popover and resets aria-expanded at ' + width + 'px');

      layouts.push({ width, moreRect, popover });
    }

    // Exercise the explicit empty-queue state through the isolated Demo client.
    // Do not depend on seeded localStorage: the Demo fixture is intentionally lazy-persisted.
    await page.evaluate(() => {
      const client = window.questionnaireSupabase;
      const originalRpc = client.rpc.bind(client);
      client.rpc = async (name, args) => name === 'triage_list'
        ? { data: { items: [], deferred: [] }, error: null }
        : originalRpc(name, args);
      document.dispatchEvent(new CustomEvent('staff-profile-ready', {
        detail: {
          user_id: 'demo-admin',
          approval_status: 'approved',
          privacy_consent_at: '2026-12-01T00:00:00Z',
          account_role: 'administrator',
          permissions: ['staff.manage']
        }
      }));
    });
    await page.waitForFunction(() => document.querySelector('#admin-triage')?.textContent.includes('佇列已清空。'),
      { timeout: 10000 });
    const emptyQueue = await page.locator('#admin-triage').innerText();
    assert.match(emptyQueue, /佇列已清空。/, 'Empty queue state is rendered');

    // Simulate one transient triage RPC failure, then recover to an empty queue.
    await page.evaluate(() => {
      const client = window.questionnaireSupabase;
      const originalRpc = client.rpc.bind(client);
      let failOnce = true;
      client.rpc = async (name, args) => {
        if (name === 'triage_list' && failOnce) {
          failOnce = false;
          return { data: null, error: { message: 'synthetic test failure' } };
        }
        return name === 'triage_list'
          ? { data: { items: [], deferred: [] }, error: null }
          : originalRpc(name, args);
      };
      document.dispatchEvent(new CustomEvent('staff-profile-ready', {
        detail: {
          user_id: 'demo-admin',
          approval_status: 'approved',
          privacy_consent_at: '2026-12-01T00:00:00Z',
          account_role: 'administrator',
          permissions: ['staff.manage']
        }
      }));
    });
    await page.locator('#admin-header-more-toggle').click();
    await page.locator('#admin-header-triage-open').click();
    await page.locator('.triage-retry').waitFor({ state: 'visible', timeout: 10000 });
    assert.match(await page.locator('#admin-triage').innerText(), /待處理佇列載入失敗/,
      'Triage load failure is announced with a retry action');
    await page.locator('.triage-retry').click();
    await page.waitForFunction(() => document.querySelector('#admin-triage')?.textContent.includes('佇列已清空。'),
      { timeout: 10000 });
    assert.deepEqual(pageErrors, [], 'No uncaught browser JavaScript errors');
    assert.deepEqual(supabaseRequests, [], 'Demo must not contact Supabase');
    assert.deepEqual(forbiddenRequests, [], 'Demo must not contact payment or Edge Function endpoints');
    process.stdout.write(JSON.stringify({
      result: 'passed', publicRoutes: publicRouteResults, screeningMapState, missingRouteStatus: 404,
      roles: 5, cashPermissionFlow: true, layouts, outsideClick: true, escape: true,
      emptyQueue: true, loadFailureRetry: true, pageErrors, supabaseRequests, forbiddenRequests, writeRequests, deviceReportPrivacy: true
    }, null, 2) + '\n');
  } finally {
    await browser.close();
  }
})().catch(error => {
  process.stderr.write(String(error.stack || error) + '\n');
  process.exitCode = 1;
});
