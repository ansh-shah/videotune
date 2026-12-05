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
    defaultPlaybackRate: 1,
    /* A new source: the browser resets the speed to the default, as the spec says. */
    loadNext() {
      this.playbackRate = this.defaultPlaybackRate;
      el.dispatch('loadstart', {});
    },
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

function page({ binds, settings = {} } = {}) {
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
  speedLock.init(() => settings);
  const actions = {
    toggleSpeedLock(info) {
      const result = speedLock.toggle(info);
      if (result) huds.push(result);
    },
    speedUp() { huds.push(speedLock.step(1)); },
    speedDown() { huds.push(speedLock.step(-1)); }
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

test('with carry-over off, a new video or a different player ends the lock', async () => {
  const app = page({ settings: { speedCarryOver: false } });
  const v = video();
  app.select(v);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  assert.equal(v.defaultPlaybackRate, 1, 'the element default is left alone');
  v.loadNext();
  await settle();
  assert.equal(app.speedLock.isLocked(), false);
  assert.equal(v.playbackRate, 1, 'the next video starts at the player speed');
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

test('by default the speed carries over to the next video, even when the player resets it', async () => {
  const app = page();
  const v = video();
  app.select(v);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  assert.equal(v.defaultPlaybackRate, 2, 'new sources start at the locked speed');
  app.advance(10_000);
  v.loadNext();
  assert.equal(v.playbackRate, 2, 'the browser starts the next video at the locked speed');
  app.advance(1000);
  v.playbackRate = 1; // YouTube applies its own speed while the video loads
  await settle();
  assert.equal(v.playbackRate, 2);
  v.dispatch('playing', {});
  app.advance(10_000);
  v.playbackRate = 1.5; // later, a pick from the player's menu wins
  await settle();
  assert.equal(v.playbackRate, 1.5);
  assert.equal(app.speedLock.isLocked(), false);
  assert.equal(v.defaultPlaybackRate, 1, 'the element default is put back');
});

test('by default the speed follows the tab to a different player', async () => {
  const app = page();
  const v = video();
  app.select(v);
  app.keydown('KeyS', { altKey: false }); // unrelated key
  app.keydown('Period', { altKey: true });
  app.keydown('Period', { altKey: true });
  await settle();
  const other = video();
  app.select(other);
  await settle();
  assert.equal(other.playbackRate, 1.2);
  assert.equal(v.defaultPlaybackRate, 1, 'the old player is let go');
});

test('Alt + . and Alt + , step by 0.1 from the current speed, and change the locked speed while locked', async () => {
  const app = page();
  const v = video(1.25);
  app.select(v);
  assert.equal(app.keydown('Period', { altKey: true }).defaultPrevented, true);
  await settle();
  assert.equal(v.playbackRate, 1.35);
  app.keydown('Comma', { altKey: true });
  app.keydown('Comma', { altKey: true });
  app.keydown('Comma', { altKey: true });
  await settle();
  assert.equal(v.playbackRate, 1.05, 'no floating point drift');
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  assert.equal(v.playbackRate, 2);
  app.keydown('Period', { altKey: true });
  await settle();
  assert.equal(v.playbackRate, 2.1);
  assert.equal(app.speedLock.isLocked(), true, 'still locked, now at 2.1×');
  app.advance(5000);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  assert.equal(v.playbackRate, 1.05, 'unlocking goes back to the speed from before the lock');
  assert.equal(app.keydown('Period').defaultPrevented, false, 'plain . is left to the page');
});

test('after adjusting a lock, Space + B switches between normal speed and the adjusted speed', async () => {
  const app = page();
  const v = video();
  app.select(v);
  const lockKeys = async () => {
    app.advance(5000);
    app.keydown('Space');
    app.keydown('KeyB');
    app.keyup('Space');
    await settle();
    return v.playbackRate;
  };
  assert.equal(await lockKeys(), 2);
  app.keydown('Period', { altKey: true });
  await settle();
  assert.equal(v.playbackRate, 2.1);
  assert.equal(await lockKeys(), 1, 'back to normal, not 2×');
  assert.equal(await lockKeys(), 2.1, 'locks at the adjusted speed');
  assert.equal(await lockKeys(), 1);
  assert.deepEqual(app.huds.map(h => [h.rate, h.locked]),
    [[2, true], [2.1, true], [1, false], [2.1, true], [1, false]]);
});

test('changing the Locked speed setting replaces an adjusted lock speed', async () => {
  const settings = {};
  const app = page({ settings });
  const v = video();
  app.select(v);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  app.keydown('Period', { altKey: true });
  app.advance(5000);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  settings.lockRate = 3;
  app.advance(5000);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  assert.equal(v.playbackRate, 3);
});

test('the lock speed and the step come from settings, and unlocking resumes a stepped speed', async () => {
  const app = page({ settings: { lockRate: 3.5, speedStep: 0.25 } });
  const v = video();
  app.select(v);
  app.keydown('Period', { altKey: true });
  await settle();
  assert.equal(v.playbackRate, 1.25);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  assert.equal(v.playbackRate, 3.5);
  app.advance(5000);
  app.keydown('Space');
  app.keydown('KeyB');
  app.keyup('Space');
  await settle();
  assert.equal(v.playbackRate, 1.25);
  assert.equal(app.speedLock.getTarget(), 1.25, 'still holding the stepped speed');
  assert.deepEqual(app.huds.map(h => h.rate), [1.25, 3.5, 1.25]);
});

test('steps stop at the browser limits', async () => {
  const app = page({ settings: { speedStep: 1 } });
  const v = video(15.5);
  app.select(v);
  app.keydown('Period', { altKey: true });
  await settle();
  assert.equal(v.playbackRate, 16);
  const low = page({ settings: { speedStep: 1 } });
  const slow = video(0.3);
  low.select(slow);
  low.keydown('Comma', { altKey: true });
  await settle();
  assert.equal(slow.playbackRate, 0.1);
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
