// Run against the local Next app with a temporary runner (no project dependency):
// npm exec --package=playwright -- node --test scripts/lead-attribution.browser.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
function playwright() {
  try { return require('playwright'); } catch { /* npm exec exposes its bin directory. */ }
  for (const bin of (process.env.PATH ?? '').split(delimiter)) {
    try { return require(join(bin, '..', 'playwright')); } catch { /* Try the next bin. */ }
  }
  throw new Error('Run this browser test through npm exec --package=playwright.');
}

const base = process.env.LEAD_TEST_BASE_URL ?? 'http://127.0.0.1:3100';

test('attribution in the running Next app and real browser history', { timeout: 180_000 }, async t => {
  const browser = await playwright().chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  t.after(() => context.close());
  await context.addInitScript(() => {
    localStorage.setItem('ideal_solutions_cookie_consent', 'accepted');
  });
  // Never deliver test leads or analytics to external services.
  await context.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(`${base}/api/lead`)) return route.fulfill({ json: { ok: true } });
    if (url.startsWith(base)) return route.continue();
    if (url.startsWith('https://challenges.cloudflare.com/turnstile/v0/api.js')) {
      return route.fulfill({ contentType: 'application/javascript', body:
        'window.__widgetRenders = 0; window.turnstile = {render: (_node, options) => { window.__widgetRenders++; setTimeout(() => options.callback("test-token"), 0); return "test-widget"; }, remove() {}, reset() {}};' });
    }
    return route.abort();
  });
  const page = await context.newPage();

  async function ready(target = page) {
    await target.waitForURL(url => url.pathname === '/book-consultation');
    await target.waitForFunction(() => {
      const form = document.querySelector('form');
      return form && Object.keys(form).some(key => key.startsWith('__reactProps$'));
    });
  }
  async function submit(expected, target = page) {
    await ready(target);
    if (await target.getByTestId('turnstile-widget').count()) {
      await target.waitForFunction(() => window.__widgetRenders > 0);
    }
    const initialRenders = await target.evaluate(() => window.__widgetRenders);
    const form = target.locator('form').filter({ has: target.locator('input[name="name"]') });
    await form.locator('[name="name"]').fill('Browser Test');
    await form.locator('[name="company"]').fill('Example');
    await form.locator('[name="email"]').fill('browser@example.com');
    await form.locator('[name="phone"]').fill('+2348012345678');
    await form.locator('[name="serviceInterest"]').selectOption('Smart Hands & Technical Support');
    await form.locator('[name="message"]').fill('Automated local browser test project.');
    await form.locator('[name="marketingConsent"]').check();
    // On a Turnstile-enabled local run, field renders must preserve the widget.
    const renders = await target.evaluate(() => window.__widgetRenders);
    if (renders !== undefined) assert.equal(renders, initialRenders, 'typing must not recreate the verification widget');
    // Observe the existing GA4 queue rather than replacing its lazily loaded
    // gtag function. This also verifies reuse of the real installation.
    await target.waitForFunction(() => typeof window.gtag === 'function');
    const before = await target.evaluate(() =>
      window.dataLayer.filter(args => args[1] === 'generate_lead').length);
    await form.locator('button[type="submit"]').click();
    await target.getByRole('status').filter({ hasText: 'Consultation request received' }).waitFor();
    const observed = await target.evaluate(start =>
      window.dataLayer.filter(args => args[1] === 'generate_lead').slice(start).map(args => Array.from(args)), before);
    assert.deepEqual(observed, [
      ['event', 'generate_lead', { form_name: expected, currency: 'NGN' }],
    ]);
  }

  let contactUrl;
  await t.test('/contact redirects, strips conflicting markers, and submits as contact', async () => {
    await page.goto(`${base}/contact?enquiryContext=contact&enquiryContext=consultation`);
    await ready();
    assert.equal(new URL(page.url()).searchParams.has('enquiryContext'), false);
    assert.equal(new URL(page.url()).hash, '#project-enquiry');
    await submit('contact');
    contactUrl = page.url();
  });
  await t.test('copied URL in another tab defaults to consultation', async () => {
    const copied = await context.newPage();
    try { await copied.goto(contactUrl); await submit('consultation', copied); }
    finally { await copied.close(); }
  });
  await t.test('direct URLs ignore missing, invalid, conflicting, repeated, and bookmarked markers', async () => {
    for (const suffix of ['', '?enquiryContext=invalid', '?enquiryContext=contact',
      '?enquiryContext=contact&enquiryContext=consultation', '?enquiryContext=contact&enquiryContext=contact']) {
      await page.goto(`${base}/book-consultation${suffix}`);
      await submit('consultation');
    }
  });
  await t.test('browser back/forward restores each entry origin', async () => {
    await page.goto(`${base}/contact`); await ready();
    await page.goto(`${base}/book-consultation?enquiryContext=contact`); await ready();
    await page.goBack(); await submit('contact');
    await page.goForward(); await submit('consultation');
  });
  await t.test('a Next client navigation to consultation clears prior contact attribution', async () => {
    await page.goto(`${base}/contact`); await ready();
    await page.locator('a[href="/book-consultation"]').first().evaluate(link => link.click());
    await page.waitForFunction(() => !window.history.state?.idealLeadOrigin);
    await submit('consultation');
  });
  await t.test('mobile service and consultation call links record intent without creating a lead', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [path, category, source] of [
      ['/services/data-centre-deployment/server-installation-configuration', 'server_installation', 'service_hero'],
      ['/services/structured-lan-cabling', 'structured_cabling', 'service_hero'],
      ['/book-consultation', 'consultation', 'consultation'],
    ]) {
      await page.goto(`${base}${path}`);
      await page.waitForFunction(() => typeof window.gtag === 'function');
      await page.evaluate(() => {
        window.__contactEvents = [];
        window.gtag = (...args) => window.__contactEvents.push(args);
        // Registered after the app listener: prevent opening a real dialler.
        document.addEventListener('click', event => event.preventDefault(), { once: true });
      });
      const call = page.locator(`a[data-contact-source="${source}"][data-contact-method="phone"]`);
      await call.click();
      assert.deepEqual(await page.evaluate(() => window.__contactEvents), [[
        'event', 'contact_click', { contact_method: 'phone', contact_source: source, service_category: category },
      ]]);
      const href = await call.getAttribute('href'); assert.match(href, /^tel:\+?\d+$/);
      await page.evaluate(() => {
        window.__contactEvents = [];
        document.addEventListener('click', event => event.preventDefault(), { once: true });
      });
      const whatsapp = page.locator(`a[data-contact-source="${source}"][data-contact-method="whatsapp"]`);
      assert.equal(await whatsapp.getAttribute('href'), 'https://wa.me/2348050274481');
      await whatsapp.click();
      assert.deepEqual(await page.evaluate(() => window.__contactEvents), [[
        'event', 'contact_click', { contact_method: 'whatsapp', contact_source: source, service_category: category },
      ]]);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    }
  });
  await t.test('contact tracking rechecks consent while mounted', async () => {
    await page.evaluate(() => {
      localStorage.removeItem('ideal_solutions_cookie_consent');
      document.cookie = 'ideal_solutions_cookie_consent=;Max-Age=0;Path=/';
      window.__contactEvents = [];
      document.addEventListener('click', event => event.preventDefault(), { once: true });
    });
    await page.locator('a[data-contact-source="consultation"][data-contact-method="phone"]').click();
    assert.deepEqual(await page.evaluate(() => window.__contactEvents), []);
  });
  await t.test('without JavaScript the fallback still reaches the same visible form', async () => {
    const noScript = await browser.newContext({ javaScriptEnabled: false });
    try {
      const fallback = await noScript.newPage();
      await fallback.goto(`${base}/contact`);
      await fallback.waitForURL(url => url.pathname === '/book-consultation');
      await fallback.locator('form input[name="name"]').waitFor();
    } finally { await noScript.close(); }
  });
});
