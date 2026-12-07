import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

// Execute the real widget component with effect dependencies and cleanup. The
// Cloudflare boundary is fake; no external challenge or lead is submitted.
function harness() {
  const hooks = [];
  const effects = [];
  let cursor = 0;
  const renders = [];
  const removes = [];
  const resets = [];
  const equal = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const react = {
    useRef(value) { const i = cursor++; return hooks[i] ??= { current: value }; },
    useCallback(fn, deps) {
      const i = cursor++;
      if (!equal(hooks[i]?.deps, deps)) hooks[i] = { deps, fn };
      return hooks[i].fn;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!equal(hooks[i]?.deps, deps)) effects.push(() => {
        hooks[i]?.cleanup?.();
        hooks[i] = { deps, cleanup: fn() };
      });
    },
  };
  const jsx = (type, props) => {
    if (type === 'div') props.ref.current ??= {};
    return { type, props };
  };
  const compiledModule = { exports: {} };
  const source = readFileSync(new URL('../components/forms/turnstile-field.tsx', import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, {
    module: compiledModule, exports: compiledModule.exports,
    require: name => name === 'react' ? react : name === 'next/script' ? { default: 'script' } : { jsx, jsxs: jsx },
    process: { env: { NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'test-site' } },
    window: { turnstile: {
      render(_container, options) { renders.push(options); return `widget-${renders.length}`; },
      remove: id => removes.push(id), reset: id => resets.push(id),
    } },
  });
  return {
    renders, removes, resets,
    render(props) {
      cursor = 0;
      const tree = compiledModule.exports.TurnstileField(props);
      effects.splice(0).forEach(run => run());
      return tree.props.children[0].props;
    },
    unmount() { hooks.forEach(hook => hook?.cleanup?.()); hooks.length = 0; },
  };
}

test('typing and changed callbacks preserve one widget and use the latest callback', () => {
  const h = harness();
  const old = [], latest = [];
  h.render({ onVerify: t => old.push(t), onError() {} });
  const script = h.render({ onVerify: t => latest.push(t), onError() {} });
  script.onLoad(); script.onReady();
  assert.equal(h.renders.length, 1);
  assert.equal(h.removes.length, 0);
  assert.equal(h.resets.length, 0, 'initial mount must not reset a newly issued token');
  h.renders[0].callback('valid-token');
  assert.deepEqual(latest, ['valid-token']); assert.deepEqual(old, []);
  h.renders[0]['expired-callback']();
  assert.deepEqual(latest, ['valid-token', '']);
  h.render({ onVerify: t => latest.push(t), resetKey: 1 });
  assert.deepEqual(h.resets, ['widget-1']);
  assert.equal(h.renders.length, 1);
});

test('challenge and script errors clear the token and notify the form', () => {
  const h = harness(); const tokens = []; let errors = 0;
  const script = h.render({ onVerify: t => tokens.push(t), onError: () => errors++ });
  h.renders[0]['error-callback'](); script.onError();
  assert.deepEqual(tokens, ['', '']); assert.equal(errors, 2);
});

test('unmount cleans up once; remount creates one replacement widget', () => {
  const h = harness();
  h.render({ onVerify() {} }); h.unmount();
  assert.deepEqual(h.removes, ['widget-1']);
  const script = h.render({ onVerify() {} }); script.onReady();
  assert.equal(h.renders.length, 2);
  assert.deepEqual(h.removes, ['widget-1']);
});
