#!/usr/bin/env node
// Screenshot every screen with a real browser, against the running app.
//   node scripts/shots.mjs --phase=setup   (fresh database: setup + login)
//   node scripts/shots.mjs --phase=admin   (signed in: every admin screen + portal)
// Output: /downloads/screenshots/*.png

import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.SRC_BASE || 'http://localhost:3000';
const OUT = process.env.SRC_SHOTS || '/downloads/screenshots';
const PHASE = (process.argv.find((a) => a.startsWith('--phase=')) || '--phase=admin').split('=')[1];
const EMAIL = process.env.SRC_EMAIL || 'owner@srcreations.test';
const PASSWORD = process.env.SRC_PASSWORD || 'SRcreations2026';

fs.mkdirSync(OUT, { recursive: true });

const problems = [];
let count = 0;

async function shot(page, name, { fullPage = true, width, height, mobile = false } = {}) {
  const exists = fs.existsSync(path.join(OUT, `${name}.png`));
  if (exists && !process.env.SRC_FORCE) {
    console.log(`  skip ${name}.png (already captured)`);
    return;
  }
  if (width) {
    await page.setViewport({ width, height: height || 900, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
  } else if (!process.env.SRC_KEEP_VIEWPORT) {
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  }
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, fullPage });
  const stat = fs.statSync(file);
  count += 1;
  console.log(`  shot ${name}.png  ${(stat.size / 1024).toFixed(0)} KB`);
}

async function main() {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(15000);
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`console error on ${page.url()}: ${msg.text()}`);
  });
  page.on('pageerror', (err) => problems.push(`page error on ${page.url()}: ${err.message}`));
  page.on('response', (res) => {
    if (res.status() >= 400 && !res.url().includes('/favicon') && !res.url().includes('this-page-does-not-exist')) {
      problems.push(`HTTP ${res.status()} for ${res.url()}`);
    }
  });

  if (PHASE === 'setup') {
    await page.goto(`${BASE}/setup`, { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 300));
    await shot(page, '01-first-run-setup');
    await shot(page, '01b-first-run-setup-mobile', { width: 390, height: 844, mobile: true });
    await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 300));
    await shot(page, '02-sign-in');
  } else {
    await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 200));
    await page.type('input[name="email"]', EMAIL);
    await page.type('input[name="password"]', PASSWORD);
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('button[type="submit"]')]);
    if (!/\/admin/.test(page.url())) throw new Error(`Sign-in failed, landed on ${page.url()}`);
    await shot(page, '03-dashboard');

    const screens = [
      ['04-clients-list', '/admin/clients'],
      ['05-client-detail', '/admin/clients/1'],
      ['06-client-new', '/admin/clients/new'],
      ['07-client-edit', '/admin/clients/1/edit'],
      ['08-leads', '/admin/leads'],
      ['09-orders-list', '/admin/orders'],
      ['10-order-new', '/admin/orders/new'],
      ['11-order-detail', '/admin/orders/1'],
      ['12-order-edit', '/admin/orders/1/edit'],
      ['13-invoices-list', '/admin/invoices'],
      ['14-invoice-detail', '/admin/invoices/1'],
      ['15-invoice-print-view', '/admin/invoices/1?print=1'],
      ['16-payments-list', '/admin/payments'],
      ['17-record-payment', '/admin/payments/new?order_id=1'],
      ['18-receipts-list', '/admin/receipts'],
      ['19-expenses', '/admin/expenses'],
      ['20-expenses-monthly', '/admin/expenses?view=monthly'],
      ['21-accounting-overview', '/admin/accounting'],
      ['22-accounting-ledger', '/admin/accounting?tab=ledger'],
      ['23-accounting-reports', '/admin/accounting?tab=reports'],
      ['24-accounting-lead-sources', '/admin/accounting?tab=sources'],
      ['25-activity-log', '/admin/activity'],
      ['26-settings', '/admin/settings'],
      ['27-team', '/admin/team'],
      ['28-your-account', '/admin/account'],
    ];

    for (const [name, url] of screens) {
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
      await page.goto(`${BASE}${url}`, { waitUntil: 'domcontentloaded' });
      await new Promise((r) => setTimeout(r, 250));
      await shot(page, name);
    }

    // the client-facing portal, taken from the order page's own link
    await page.goto(`${BASE}/admin/orders/1`, { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 250));
    const payUrl = await page.$eval('#pay-url', (el) => el.value);
    await page.goto(payUrl, { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 250));
    await shot(page, '29-client-payment-page');
    await shot(page, '30-client-payment-page-mobile', { width: 390, height: 844, mobile: true });

    // mobile views of the private app
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await page.goto(`${BASE}/admin`, { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 250));
    await shot(page, '31-dashboard-mobile');
    await page.goto(`${BASE}/admin/orders`, { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 250));
    await shot(page, '32-orders-mobile');
    await page.goto(`${BASE}/admin/orders/1`, { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 250));
    await shot(page, '33-order-detail-mobile');
    // the slide-out navigation, opened the way a phone user would
    await page.click('[data-toggle-sidebar]');
    await new Promise((r) => setTimeout(r, 400));
    await shot(page, '34-mobile-navigation-open', { fullPage: false, width: 390, height: 844, mobile: true });

    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
    await page.goto(`${BASE}/admin/this-page-does-not-exist`, { waitUntil: 'domcontentloaded' });
    await shot(page, '35-error-page');
  }

  await browser.close();
  console.log(`\n${count} screenshots written to ${OUT}`);
  if (problems.length) {
    console.log('\nBrowser problems seen:');
    for (const p of problems) console.log(`  - ${p}`);
    process.exitCode = 1;
  } else {
    console.log('No console errors, page errors or failed requests.');
  }
}

main().catch((err) => {
  console.error('Screenshot run failed:', err.message);
  process.exitCode = 1;
});
