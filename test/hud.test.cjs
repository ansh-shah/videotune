const test = require('node:test');
const assert = require('node:assert/strict');
const { context, load, event } = require('./helpers.cjs');

function element(tag) {
  return {
    tagName: tag.toUpperCase(), style: {}, children: [], parentNode: null, textContent: '',
    appendChild(child) { child.parentNode?.removeChild(child); child.parentNode = this; this.children.push(child); return child; },
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; }
  };
}

function page() {
  const timers = [];
  const body = element('body');
  const fullscreen = element('div');
  fullscreen.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1600, right: 1600, bottom: 900 });
  const player = element('div');
  player.getBoundingClientRect = () => ({ left: 100, top: 56, width: 800, right: 900, bottom: 506 });
  const video = element('video');
  video.closest = selector => (selector === '.html5-video-player' ? player : null);
  const document = { body, fullscreenElement: null, createElement: element };
  const ctx = context({
    document, window: { innerWidth: 1600 },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {}
  });
  ctx.VTX = { videoFinder: { getActiveVideo: () => video } };
  load(ctx, 'src/content/hud.js');
  return { document, body, fullscreen, timers, hud: ctx.VTX.hud };
}

test('the note uses YouTube\'s 2× pill and sits 20 px below the top centre of the player', () => {
  const app = page();
  app.hud.show('Zoom 110%');
  const note = app.body.children[0];
  assert.equal(note.textContent, 'Zoom 110%');
  assert.equal(note.style.left, '500px');
  assert.equal(note.style.top, '76px');
  for (const rule of ['background:rgba(0,0,0,0.6)', 'height:32px', 'padding:6px 16px', 'border-radius:18px',
    'font:500 14px/20px "YouTube Noto"', 'transform:translateX(-50%)']) {
    assert.ok(note.style.cssText.includes(rule), rule);
  }
  assert.doesNotMatch(note.style.cssText, /left:18px|top:18px/, 'not the old corner position');
  assert.equal(note.style.opacity, '1');
  const hide = app.timers.at(-1);
  assert.equal(hide.ms, 700);
  hide.fn();
  assert.equal(note.style.opacity, '0');
});

test('a longer duration can be asked for', () => {
  const app = page();
  app.hud.show('2× speed locked', 945);
  assert.equal(app.timers.at(-1).ms, 945);
});

test('in full screen the note moves inside the full screen element and centres on the screen', () => {
  const app = page();
  app.hud.show('Zoom 110%');
  app.document.fullscreenElement = app.fullscreen;
  app.hud.show('Zoom 120%');
  const note = app.fullscreen.children[0];
  assert.ok(note, 'drawn inside the full screen element');
  assert.equal(app.body.children.length, 0, 'one note, not two');
  assert.equal(note.style.left, '800px');
  assert.equal(note.style.top, '20px');
  app.hud.teardown();
  assert.equal(app.fullscreen.children.length, 0);
});

test('every shortcut note goes through the shared HUD, and speed notes stay 35% longer', async () => {
  const shown = [];
  let actions;
  const module = { init() {}, teardown() {}, setEnabled() {} };
  const ctx = context({
    chrome: { runtime: { onMessage: event() } },
    location: { href: 'https://www.youtube.com/watch', hostname: 'www.youtube.com' }
  });
  load(ctx, 'src/common/sites.js');
  let locked = false;
  Object.assign(ctx.VTX, {
    transform: { ...module, zoomIn() {}, zoomOut() {}, moveUp() {}, moveDown() {}, moveLeft() {}, moveRight() {}, reset() {},
      getState: () => ({ scale: 1.1, x: 0, y: -25 }) },
    autoAlign: { ...module, toggle: async () => true },
    cursorHide: module,
    videoFinder: { ...module, getActiveVideo: () => ({}) },
    keybinds: { ...module, init(get, map) { actions = map; } },
    speedLock: { ...module, toggle() { locked = !locked; return { locked, rate: locked ? 2 : 1 }; }, step: dir => (dir > 0 ? { rate: 2.1, locked: true } : { rate: 1, locked: false }) },
    hud: { ...module, show(text, ms) { shown.push([text, ms]); } },
    settings: { effective: async () => ({ autoAlign: false, cursorHide: false }), onChange() {} }
  });
  load(ctx, 'src/content/main.js');
  actions.zoomIn();
  actions.moveUp();
  actions.reset();
  await actions.toggleAutoAlign();
  await new Promise(resolve => setTimeout(resolve, 0));
  actions.toggleSpeedLock();
  actions.toggleSpeedLock();
  actions.speedUp();
  actions.speedDown();
  assert.deepEqual(shown, [
    ['Zoom 110%', undefined],
    ['Down −25 px', undefined],
    ['Framing reset', undefined],
    ['Auto-align on', undefined],
    ['2× speed locked', 945],
    ['Normal speed', 945],
    ['2.1× speed locked', undefined],
    ['Normal speed', undefined]
  ]);
});
