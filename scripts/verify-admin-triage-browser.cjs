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
      assert.equal(await page.locator('#admin-header-more-menu').isVisible(), true, 'More menu opens at ' + width + 'px');
      const triageButton = page.locator('#admin-header-triage-open');
      await triageButton.waitFor({ state: 'visible' });
      await triageButton.click();
      await page.waitForFunction(() => !document.querySelector('#admin-triage-popover')?.hidden);
      const popover = await page.locator('#admin-triage-popover').evaluate(element => {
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
      layouts.push({ width, moreRect, popover });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.querySelector('#admin-triage-popover').hidden);

      // Reopen the queue and verify a click outside the toolbar dismisses it.
      await more.click();
      await triageButton.click();
      await page.mouse.click(width - 4, 780);
      await page.waitForFunction(() => document.querySelector('#admin-triage-popover').hidden);
    }

    // Exercise the actual rendered empty and failed states using the Demo-local
    // client only; no Supabase or external network request is made.
    await page.evaluate(() => {
      const client = window.questionnaireSupabase;
      if (!client || typeof client.rpc !== 'function') {
        throw new Error('Demo-local questionnaire client is unavailable');
      }
      const originalRpc = client.rpc.bind(client);
      let scenario = 'empty';
      let remainingFailures = 0;
      client.rpc = (name, args) => {
        if (name === 'triage_list') {
          if (scenario === 'error' && remainingFailures > 0) {
            remainingFailures -= 1;
            return Promise.resolve({ data: null, error: { message: 'Synthetic triage list failure' } });
          }
          return Promise.resolve({ data: { items: [], deferred: [] }, error: null });
        }
        return originalRpc(name, args);
      };
      window.setTriageSmokeScenario = next => {
        scenario = next;
        remainingFailures = next === 'error' ? 1 : 0;
        document.dispatchEvent(new CustomEvent('staff-profile-ready', { detail: {
          user_id: 'demo-smoke-admin',
          account_role: 'administrator',
          approval_status: 'approved',
          privacy_consent_at: '2026-12-28T00:00:00Z',
          permissions: []
        } }));
      };
    });

    const openTriage = async () => {
      await page.locator('#admin-header-more-toggle').click();
      const entry = page.locator('#admin-header-triage-open');
      await entry.waitFor({ state: 'visible' });
      await entry.click();
      await page.waitForFunction(() => !document.querySelector('#admin-triage-popover')?.hidden);
    };

    await page.evaluate(() => window.setTriageSmokeScenario('empty'));
    await page.waitForFunction(() => document.querySelector('#admin-triage')?.textContent.includes('佇列已清空'));
    await openTriage();
    await page.locator('#admin-triage').getByText('佇列已清空。').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#admin-triage-popover').hidden);

    await page.evaluate(() => window.setTriageSmokeScenario('error'));
    await page.waitForFunction(() => document.querySelector('#admin-header-triage-count')?.textContent === '!');
    await openTriage();
    await page.locator('#admin-triage .triage-retry').waitFor({ state: 'visible' });
    await page.locator('#admin-triage').getByText(/待處理佇列載入失敗/).waitFor({ state: 'visible' });
    await page.locator('#admin-triage .triage-retry').click();
    await page.waitForFunction(() => document.querySelector('#admin-triage')?.textContent.includes('佇列已清空'));
    assert.equal(await page.locator('#admin-triage .triage-retry').count(), 0,
      'Retry should clear the transient error and restore the empty-queue state');
    assert.notEqual(await page.locator('#admin-header-triage-count').textContent(), '!',
      'Retry should clear the failed queue indicator');

    assert.deepEqual(pageErrors, [], 'No uncaught browser JavaScript errors');
    assert.deepEqual(supabaseRequests, [], 'Demo must not contact Supabase');
    process.stdout.write(JSON.stringify({ result: 'passed', roles: 5, layouts, pageErrors, supabaseRequests }, null, 2) + '\n');
  } finally {
    await browser.close();
  }
})().catch(error => {
  process.stderr.write(String(error.stack || error) + '\n');
  process.exitCode = 1;
});
