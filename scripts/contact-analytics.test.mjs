import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function harness() {
  const listeners = new Set(); const events = [];
  let consent = true;
  class Element { closest() { return this.anchor ?? this; } }
  class Anchor extends Element {
    constructor(method = 'phone', source = 'service_hero', href = 'tel:+2348050274481') {
      super(); this.dataset = { contactMethod: method, contactSource: source }; this.href = href;
      this.textContent = 'Customer name and private message must never be read';
    }
  }
  const window = {
    location: { pathname: '/services/structured-lan-cabling', search: '?email=private@example.com' },
    gtag: (...args) => events.push(args),
  };
  const compiledModule = { exports: {} };
  const source = readFileSync(new URL('../lib/contact-analytics.ts', import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    module: compiledModule, exports: compiledModule.exports,
    require: () => ({ hasAnalyticsConsent: () => consent }),
    window, document: { addEventListener: (_name, fn) => listeners.add(fn), removeEventListener: (_name, fn) => listeners.delete(fn) },
    Element, HTMLAnchorElement: Anchor, URL,
  });
  return {
    subscribe: compiledModule.exports.subscribeContactClicks,
    window, listeners, events, Anchor,
    consent: value => { consent = value; },
    click(target = new Anchor(), overrides = {}) {
      const event = { target, button: 0, defaultPrevented: false, ...overrides };
      listeners.forEach(listener => listener(event));
    },
    nestedClick() { const node = new Element(); node.anchor = new Anchor(); this.click(node); },
  };
}

test('one consented contact intent uses only fixed non-personal labels, never generate_lead', () => {
  const h = harness(); h.subscribe(); h.nestedClick();
  assert.deepEqual(JSON.parse(JSON.stringify(h.events)), [[
    'event', 'contact_click', { contact_method: 'phone', contact_source: 'service_hero', service_category: 'structured_cabling' },
  ]]);
  assert.doesNotMatch(JSON.stringify(h.events), /8050274481|private@|Customer name/);
});

test('multiple instances and remounts share one listener, clean up and count separate clicks', () => {
  const h = harness(); const first = h.subscribe(); const second = h.subscribe();
  assert.equal(h.listeners.size, 1); h.click(); assert.equal(h.events.length, 1);
  first(); first(); h.click(); assert.equal(h.events.length, 2);
  second(); assert.equal(h.listeners.size, 0); h.click(); assert.equal(h.events.length, 2);
  const third = h.subscribe(); h.click(); assert.equal(h.events.length, 3); third();
  assert.equal(h.listeners.size, 0);
});

test('missing or removed consent suppresses clicks despite a remaining gtag function', () => {
  const h = harness(); h.subscribe(); h.consent(false); h.click(); assert.equal(h.events.length, 0);
  h.consent(true); h.click(); assert.equal(h.events.length, 1);
  h.consent(false); h.click(); assert.equal(h.events.length, 1);
});

test('unavailable and throwing analytics never prevent contact navigation or blindly retry', () => {
  const h = harness(); h.subscribe(); h.window.gtag = undefined;
  assert.doesNotThrow(() => h.click());
  let attempts = 0;
  h.window.gtag = () => { attempts++; throw new Error('Analytics failed'); };
  assert.doesNotThrow(() => h.click()); assert.equal(attempts, 1);
});

test('only explicitly marked valid contact links and primary clicks are measured', () => {
  const h = harness(); h.subscribe();
  for (const [method, source, href] of [
    [undefined, undefined, 'tel:12345'], ['phone', 'unknown', 'tel:12345'],
    ['phone', 'service_hero', 'https://example.com'], ['whatsapp', 'footer', 'https://wa.me.attacker.example/123'],
    ['whatsapp', 'footer', 'http://wa.me/123'], ['email', 'footer', 'mailto:private@example.com'],
  ]) {
    const anchor = new h.Anchor(method, source, href);
    if (!method) anchor.dataset = {};
    h.click(anchor);
  }
  h.click(new h.Anchor(), { button: 1 }); h.click(new h.Anchor(), { defaultPrevented: true }); h.click(null);
  assert.equal(h.events.length, 0);
  h.click(new h.Anchor('whatsapp', 'footer', 'https://wa.me/123?text=private-message'));
  assert.equal(h.events.length, 1); assert.doesNotMatch(JSON.stringify(h.events), /private-message|123/);
});

test('unknown paths and personal query strings never become event parameters', () => {
  const h = harness(); h.subscribe(); h.window.location.pathname = '/private-customer-name'; h.click();
  assert.equal(h.events[0][2].service_category, 'other');
  for (const [path, expected] of [
    ['/book-consultation', 'consultation'], ['/services/data-centre-deployment', 'data_centre'],
    ['/services/data-centre-deployment/server-installation-configuration', 'server_installation'],
  ]) { h.window.location.pathname = path; h.click(); assert.equal(h.events.at(-1)[2].service_category, expected); }
});
