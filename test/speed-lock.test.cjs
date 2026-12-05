const test = require('node:test');
const assert = require('node:assert/strict');
const { context, load } = require('./helpers.cjs');

function target() {
  const listeners = {};
  return {
    addEventListener(type, fn) { (listeners[type] ||= new Set()).add(fn); },
    removeEventListener(type, fn) { listeners[type]?.delete(fn); },
    dispatch(type, event) {
      for (const fn of [...(listeners[type] || [])]) {
        if (event.stopped) break;
        fn(event);
      }
      return event;
    },
    count(type) { return listeners[type]?.size || 0; }
  };
}

/* A media element stand-in: speed changes queue a ratechange like the real one. */
function video(rate = 1) {
  const el = target();
  let playbackRate = rate;
  Object.defineProperty(el, 'playbackRate', {
    get() { return playbackRate; },
    set(value) {
      if (value === playbackRate) return;
      playbackRate = value;
      queueMicrotask(() => el.dispatch('ratechange', {}));
    }
  });
  return Object.assign(el, {
    isConnected: true,
    paused: false,
    play() { this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; },
    getBoundingClientRect() { return { left: 0, top: 0, right: 800, bottom: 450 }; }
  });
}

function key(code, extra = {}) {
  return {
    code, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, repeat: false, target: {},
    defaultPrevented: false, stopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.stopped = true; },
    ...extra
  };
}

function page({ binds } = {}) {
  let clock = 1_000_000;
  let current = null;
  let onVideoChange = null;
  const win = target();
  const huds = [];
  const ctx = context({ window: win });
  ctx.Date = { now: () => clock };
  load(ctx, 'src/common/constants.js');
  ctx.VTX.videoFinder = { getActiveVideo: () => current, onVideoChange(fn) { onVideoChange = fn; } };
  load(ctx, 'src/content/speed-lock.js');
  load(ctx, 'src/content/keybinds.js');
  const { speedLock, keybinds } = ctx.VTX;
  speedLock.init();
  const actions = {
    toggleSpeedLock(info) {
      const result = speedLock.toggle(info);
      if (result) huds.push(result);
    }
  };
  keybinds.init(() => ({ keybinds: binds || ctx.VTX.constants.DEFAULT_KEYBINDS }), actions);
  return {
    ctx, win, huds, speedLock, keybinds,
    select(v) { current = v; if (onVideoChange) onVideoChange(v); },
    advance(ms) { clock += ms; },
    keydown(code, extra) { return win.dispatch('keydown', key(code, extra)); },
    keyup(code, extra) { return win.dispatch('keyup', key(code, extra)); },
    pointer(type, extra = {}) {
      return win.dispatch(type, key('', { button: 0, clientX: 100, clientY: 100, ...extra }));
    },
    click() { return win.dispatch('click', key('')); }
  };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const settleLong = () => new Promise(resolve => setTimeout(resolve, 200));

test('Space + B locks 2× and Space + B again goes back to the speed from before the hold', async () => {
  const app = page();
  const v = video(1.25);
  app.select(v);
  app.keydown('Space');
  v.playbackRate = 2; // YouTube's own hold kicks in before B
  const b = app.keydown('KeyB');
  assert.equal(b.defaultPrevented, true);
  assert.equal(v.playbackRate, 2);
  app.keyup('Space');
  v.playbackRate = 1.25; // YouTube ends its hold and puts its speed back
  await settle();
  assert.equal(v.playbackRate, 2, 'the lock survives the end of the hold');
  assert.equal(app.speedLock.isLocked(), true);

  app.advance(5000);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  assert.equal(v.playbackRate, 1.25);
  assert.equal(app.speedLock.isLocked(), false);
  assert.deepEqual(app.huds.map(h => [h.locked, h.rate]), [[true, 2], [false, 1.25]]);
});

test('B without a hold is left to the page', () => {
  const app = page();
  const v = video();
  app.select(v);
  const b = app.keydown('KeyB');
  assert.equal(b.defaultPrevented, false);
  assert.equal(b.stopped, false);
  assert.equal(v.playbackRate, 1);
  assert.equal(app.huds.length, 0);
});

test('a short Space + B tap keeps the video playing even if the page toggled pause on release', async () => {
  const app = page();
  const v = video();
  app.select(v);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  v.pause(); // the page reads the short press as play/pause
  await settleLong();
  assert.equal(v.paused, false);
  assert.equal(v.playbackRate, 2);
});

test('a plain Space tap is not touched', async () => {
  const app = page();
  const v = video();
  app.select(v);
  const down = app.keydown('Space');
  assert.equal(down.defaultPrevented, false);
  app.keyup('Space');
  v.pause();
  await settleLong();
  assert.equal(v.paused, true, 'normal play/pause still works');
});

test('holding the mouse on the video and pressing B locks, and the click after release is dropped', async () => {
  const app = page();
  const v = video();
  app.select(v);
  app.pointer('pointerdown');
  app.keydown('KeyB');
  app.pointer('pointerup');
  const click = app.click();
  assert.equal(click.stopped, true);
  assert.equal(app.click().stopped, false, 'only the one click is dropped');
  await settle();
  assert.equal(v.playbackRate, 2);
});

test('a mouse hold outside the video does not count', () => {
  const app = page();
  const v = video();
  app.select(v);
  app.pointer('pointerdown', { clientX: 900 });
  assert.equal(app.keydown('KeyB').defaultPrevented, false);
  assert.equal(v.playbackRate, 1);
});

test('choosing another speed later ends the lock and keeps that speed', async () => {
  const app = page();
  const v = video();
  app.select(v);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  app.advance(5000);
  v.playbackRate = 1.5;
  await settle();
  assert.equal(v.playbackRate, 1.5);
  assert.equal(app.speedLock.isLocked(), false);
});

test('a new video or a different player ends the lock', async () => {
  const app = page();
  const v = video();
  app.select(v);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  v.dispatch('loadstart', {});
  assert.equal(app.speedLock.isLocked(), false);
  assert.equal(v.count('ratechange'), 0);

  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  assert.equal(app.speedLock.isLocked(), true);
  app.select(null); // the finder can blink to null; that is not a new player
  assert.equal(app.speedLock.isLocked(), true);
  const other = video();
  app.select(other);
  assert.equal(app.speedLock.isLocked(), false);
  assert.equal(v.playbackRate, 1, 'the old player gets its speed back');
});

test('starting at 2× locks 2× and unlocks to 1×, and key repeat does not flip the lock', async () => {
  const app = page();
  const v = video(2);
  app.select(v);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keydown('KeyB', { repeat: true });
  app.keydown('KeyB', { repeat: true });
  app.keyup('Space');
  await settle();
  assert.equal(app.speedLock.isLocked(), true);
  app.advance(5000);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  assert.equal(v.playbackRate, 1);
});

test('a rebound non-hold shortcut works without a hold', async () => {
  const binds = { toggleSpeedLock: { code: 'KeyS', alt: true, shift: false, ctrl: false, meta: false, hold: false } };
  const app = page({ binds });
  const v = video();
  app.select(v);
  app.keydown('KeyS', { altKey: true });
  await settle();
  assert.equal(v.playbackRate, 2);
});

test('teardown puts the speed back and removes the listeners', async () => {
  const app = page();
  const v = video();
  app.select(v);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  app.speedLock.teardown();
  app.keybinds.teardown();
  assert.equal(v.playbackRate, 1);
  for (const type of ['keydown', 'keyup', 'pointerdown', 'pointerup', 'blur']) assert.equal(app.win.count(type), 0);
});

test('saved shortcuts without the hold flag still load, and the new action gets its default', () => {
  const ctx = context();
  load(ctx, 'src/common/constants.js');
  let stored = { global: { keybinds: { reset: { code: 'KeyR', alt: true, shift: false, ctrl: false, meta: false } } } };
  ctx.chrome = { runtime: {}, storage: { sync: { get(keys, cb) { cb(structuredClone(stored)); } } } };
  load(ctx, 'src/common/settings.js');
  return ctx.VTX.settings.load().then(data => {
    assert.equal(data.global.keybinds.reset.hold, false);
    assert.equal(data.global.keybinds.toggleSpeedLock.code, 'KeyB');
    assert.equal(data.global.keybinds.toggleSpeedLock.hold, true);
  });
});

function element(tag) {
  return {
    tagName: tag.toUpperCase(), style: {}, children: [], parentNode: null, textContent: '',
    appendChild(child) { child.parentNode?.removeChild(child); child.parentNode = this; this.children.push(child); return child; },
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; }
  };
}

function notePage() {
  const timers = [];
  const body = element('body');
  const fullscreen = element('div');
  fullscreen.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1600, right: 1600, bottom: 900 });
  const player = element('div');
  player.getBoundingClientRect = () => ({ left: 100, top: 56, width: 800, right: 900, bottom: 506 });
  const document = { body, fullscreenElement: null, createElement: element };
  const ctx = context({
    document, window: { innerWidth: 1600, addEventListener() {}, removeEventListener() {} },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }
  });
  load(ctx, 'src/common/constants.js');
  const v = video();
  v.closest = selector => (selector === '.html5-video-player' ? player : null);
  ctx.VTX.videoFinder = { getActiveVideo: () => v, onVideoChange() {} };
  load(ctx, 'src/content/speed-lock.js');
  ctx.VTX.speedLock.init();
  return { ctx, document, body, fullscreen, timers, speedLock: ctx.VTX.speedLock };
}

test('the speed note sits 20 px below the top centre of the player and stays 35% longer than the corner HUD', () => {
  const app = notePage();
  app.speedLock.showNote('2× speed locked');
  const note = app.body.children[0];
  assert.equal(note.textContent, '2× speed locked');
  assert.equal(note.style.left, '500px');
  assert.equal(note.style.top, '76px');
  assert.match(note.style.cssText, /background:rgba\(0,0,0,0\.6\)/);
  assert.match(note.style.cssText, /translateX\(-50%\)/);
  assert.equal(note.style.opacity, '1');
  const hide = app.timers.at(-1);
  assert.equal(hide.ms, 945);
  assert.equal(hide.ms, Math.round(700 * 1.35));
  hide.fn();
  assert.equal(note.style.opacity, '0');
});

test('in full screen the note moves inside the full screen element and centres on the screen', () => {
  const app = notePage();
  app.speedLock.showNote('2× speed locked');
  app.document.fullscreenElement = app.fullscreen;
  app.speedLock.showNote('Normal speed');
  const note = app.fullscreen.children[0];
  assert.ok(note, 'drawn inside the full screen element');
  assert.equal(app.body.children.length, 0);
  assert.equal(note.style.left, '800px');
  assert.equal(note.style.top, '20px');
  app.speedLock.teardown();
  assert.equal(app.fullscreen.children.length, 0);
});
