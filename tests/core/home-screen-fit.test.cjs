const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const script = readFileSync(require.resolve('../../scripts/home-screen-fit.js'), 'utf8');
const original = 'width=device-width, initial-scale=1, viewport-fit=cover';

function launch(standalone, scale) {
  const meta = { content: original };
  const view = { scale, width: 390 / scale };
  const document = Object.assign(new EventTarget(), {
    hidden: false, documentElement: { clientWidth: 390 }, querySelector: () => meta,
  });
  const window = Object.assign(new EventTarget(), { visualViewport: view });
  const tasks = new Map();
  const later = (fn, ms = 16) => { tasks.set(fn, ms); return fn; };
  const cancel = fn => tasks.delete(fn);
  const next = ms => {
    for (const [fn, delay] of [...tasks]) if (delay === ms && tasks.delete(fn)) fn();
  };
  runInNewContext(script, {
    document, window, navigator: { standalone }, requestAnimationFrame: later,
    setTimeout: later, clearTimeout: cancel, cancelAnimationFrame: cancel,
  });
  return { meta, view, document, window, next };
}

test('only a zoomed home-screen launch temporarily resets the viewport', () => {
  assert.equal(launch(false, 1.8).meta.content, original);
  assert.equal(launch(true, 1).meta.content, original);
  const { meta, next } = launch(true, 1.8);
  assert.match(meta.content, /maximum-scale=1/);
  next(16);
  next(16);
  assert.equal(meta.content, original);
});

test('resume checks late-restored zoom, releases on hide and respects a new gesture', () => {
  const { document, window, meta, view, next } = launch(true, 1);
  const visible = flag => {
    document.hidden = !flag;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  visible(false);
  visible(true);
  view.scale = 1.6;
  next(350);
  assert.notEqual(meta.content, original);
  visible(false);
  assert.equal(meta.content, original);
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  visible(true);
  assert.notEqual(meta.content, original);
  window.dispatchEvent(new Event('touchstart'));
  next(350);
  assert.equal(meta.content, original);
});
