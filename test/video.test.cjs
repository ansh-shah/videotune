const test = require('node:test');
const assert = require('node:assert/strict');
const { context, load, event } = require('./helpers.cjs');

function video(initial = {}) {
  const styles = new Map(Object.entries(initial).map(([key, value]) => [key, { value, priority: key === 'transform' ? 'important' : '' }]));
  return {
    isConnected: true,
    style: {
      getPropertyValue(key) { return styles.get(key)?.value || ''; },
      getPropertyPriority(key) { return styles.get(key)?.priority || ''; },
      setProperty(key, value, priority = '') { styles.set(key, { value, priority }); },
      removeProperty(key) { styles.delete(key); }
    }
  };
}
function transforms() {
  let current;
  let onVideoChange;
  const ctx = context({ MutationObserver: class { observe() {} disconnect() {} } });
  load(ctx, 'src/common/constants.js');
  ctx.VTX.videoFinder = { getActiveVideo: () => current, onVideoChange(fn) { onVideoChange = fn; } };
  load(ctx, 'src/content/transform.js');
  const controls = ctx.VTX.transform;
  controls.init(() => ({ zoomStep: 0.1, moveStepPx: 25 }));
  return { controls, select(next) { current = next; onVideoChange(next); } };
}
test('an untouched player keeps its original transform', () => {
  const app = transforms();
  const element = video({ transform: 'rotate(180deg)', 'transform-origin': '10% 20%' });
  app.select(element);
  assert.equal(element.style.getPropertyValue('transform'), 'rotate(180deg)');
  app.controls.teardown();
  assert.equal(element.style.getPropertyValue('transform'), 'rotate(180deg)');
});
test('reset and teardown restore inline styles and their priority', () => {
  const app = transforms();
  const element = video({ transform: 'rotate(180deg)', 'transform-origin': '10% 20%' });
  app.select(element);
  app.controls.zoomIn();
  assert.match(element.style.getPropertyValue('transform'), /scale\(1\.1\)/);
  app.controls.reset();
  assert.equal(element.style.getPropertyValue('transform'), 'rotate(180deg)');
  assert.equal(element.style.getPropertyPriority('transform'), 'important');
  assert.equal(element.style.getPropertyValue('transform-origin'), '10% 20%');
  app.controls.moveUp();
  app.controls.teardown();
  assert.equal(element.style.getPropertyValue('transform'), 'rotate(180deg)');
  assert.equal(app.controls.getState(element).y, 0);
});
test('moving control to another video restores the previous player', () => {
  const app = transforms();
  const first = video({ transform: 'rotate(180deg)' });
  const second = video();
  app.select(first);
  app.controls.zoomIn();
  app.select(second);
  assert.equal(first.style.getPropertyValue('transform'), 'rotate(180deg)');
  assert.equal(app.controls.getState(first).scale, 1);
  app.controls.moveDown();
  assert.equal(first.style.getPropertyValue('transform'), 'rotate(180deg)');
  app.controls.teardown();
  assert.equal(second.style.getPropertyValue('transform'), '');
});
test('display geometry keeps the tab identity and the measured notch inset', () => {
  const ctx = context();
  load(ctx, 'src/common/displays.js');
  const displays = ctx.VTX.displays;
  assert.equal(displays.letterboxTop(1600, 1200, 16 / 9), 150);
  assert.equal(displays.letterboxTop(1920, 1080, 16 / 9), 0);
  const tab = { width: 1512, height: 982, dpr: 2, topInset: 0 };
  const popup = { ...tab, topInset: 38, availTop: 38 };
  assert.equal(displays.prefer(tab, popup).topInset, 38);
  assert.equal(displays.prefer(tab, { width: 1920, height: 1080, dpr: 1, topInset: 50 }).topInset, 0);
  assert.equal(displays.normalize(tab).pxWidth, 3024);
});
test('video selection uses visible area and a playing video wins an area tie', () => {
  const candidate = (rect, paused = false) => ({
    isConnected: true, paused, ended: false, readyState: 4,
    getBoundingClientRect: () => ({ width: rect.right - rect.left, height: rect.bottom - rect.top, ...rect })
  });
  const cropped = candidate({ left: -900, top: 0, right: 100, bottom: 600 });
  const paused = candidate({ left: 100, top: 100, right: 700, bottom: 500 }, true);
  const playing = candidate({ left: 100, top: 100, right: 700, bottom: 500 });
  class Observer { observe() {} unobserve() {} disconnect() {} }
  const listen = { addEventListener() {}, removeEventListener() {} };
  const ctx = context({
    window: { innerWidth: 1000, innerHeight: 600, ...listen },
    document: { hidden: false, querySelectorAll: () => [cropped, paused, playing], ...listen },
    MutationObserver: Observer, ResizeObserver: Observer, IntersectionObserver: Observer
  });
  load(ctx, 'src/content/video-finder.js');
  ctx.VTX.videoFinder.init();
  assert.equal(ctx.VTX.videoFinder.getActiveVideo(), playing);
});
test('teardown messages stop only matching frames and settings cannot restart a stopped page', async () => {
  const onMessage = event();
  let stops = 0, starts = 0, change;
  const ctx = context({
    chrome: { runtime: { onMessage } },
    location: { href: 'https://video.example.com/watch', hostname: 'video.example.com' }
  });
  load(ctx, 'src/common/sites.js');
  const module = { init() { starts++; }, teardown() { stops++; }, setEnabled() {} };
  Object.assign(ctx.VTX, {
    transform: module, autoAlign: module, cursorHide: module, keybinds: module, videoFinder: module,
    settings: { effective: async () => ({ autoAlign: false, cursorHide: false }), onChange(fn) { change = fn; } }
  });
  load(ctx, 'src/content/main.js');
  await Promise.resolve();
  onMessage.emit({ type: 'VTX_TEARDOWN', pattern: '*://other.example.com/*' });
  assert.equal(stops, 0);
  onMessage.emit({ type: 'VTX_TEARDOWN', pattern: '*://video.example.com/*' });
  assert.equal(stops, 5);
  change();
  assert.equal(starts, 5);
  load(ctx, 'src/content/main.js');
  assert.equal(starts, 10);
});
