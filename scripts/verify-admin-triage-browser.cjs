#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const baseUrl = (process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '');

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const pageErrors = [];
  const supabaseRequests = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (/\.supabase\.co|supabase\.in/i.test(request.url())) supabaseRequests.push(request.url());
  });

  try {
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
    process.stdout.write(JSON.stringify({
      result: 'passed', roles: 5, layouts, outsideClick: true, escape: true,
      emptyQueue: true, loadFailureRetry: true, pageErrors, supabaseRequests
    }, null, 2) + '\n');
  } finally {
    await browser.close();
  }
})().catch(error => {
  process.stderr.write(String(error.stack || error) + '\n');
  process.exitCode = 1;
});
