const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const source = (path) => readFileSync(join(__dirname, '..', path), 'utf8');
const settle = () => new Promise(setImmediate);
const noon = new Date(2026, 10, 24, 12).getTime();

// Simulate the inputs a page can actually receive. The content script talks
// to the real worker with callback ordering matching storage changes before
// a sendMessage reply. Tests assert independently specified watch durations.
function page(pathname, initialPrefs, start = noon) {
  let now = start;
  let prefs = initialPrefs;
  let prefListener;
  let worker;
  let videoListener;
  let framingSelectsVideo = true;
  let saved;
  const changes = new Set();
  const messages = [];
  const timers = new Map();
  const location = { pathname, hostname: 'www.youtube.com' };
  class Clock extends Date { static now() { return now; } }
  class Target {
    handlers = [];
    addEventListener(type, fn, options) { this.handlers.push({ type, fn, options }); }
    emit(type, target = this) {
      for (const h of this.handlers) if (h.type === type && !h.options?.signal?.aborted) h.fn({ type, target });
    }
  }
  class Element extends Target {
    constructor(tag) { super(); this.tagName = tag.toUpperCase(); this.children = []; }
    append(...children) { for (const child of children) { child.isConnected = true; this.children.push(child); } }
    remove() { this.isConnected = false; }
    attachShadow() { return this.shadow = new Element('shadow'); }
    setAttribute() {}
    showModal() { this.open = true; }
    close() { this.open = false; }
  }
  const document = new Target();
  document.hidden = false;
  document.documentElement = new Element('html');
  document.createElement = tag => new Element(tag);
  const video = new Element('video');
  Object.assign(video, { currentTime: 0, readyState: 4, playbackRate: 1, paused: true, isConnected: true });
  video.pause = () => { video.paused = true; };
  document.querySelectorAll = () => [video];
  const window = new Target();
  window.top = window;
  window.navigation = new Target();
  const VTX = {
    videoFinder: {
      getActiveVideo: () => framingSelectsVideo ? video : null,
      onVideoChange(fn) { videoListener = fn; return () => { videoListener = null; }; }
    }
  };
  const chrome = {
    runtime: {
      onMessage: { addListener: fn => { worker = fn; } },
      sendMessage(message, reply) {
        messages.push(message);
        worker(message, { frameId: 0, tab: { id: 1 }, url: 'https://www.youtube.com' + location.pathname }, reply);
      }
    },
    storage: {
      local: {
        onChanged: { addListener: fn => changes.add(fn), removeListener: fn => changes.delete(fn) },
        get: async () => ({ youtubeUsage: structuredClone(saved) }),
        set: async ({ youtubeUsage }) => {
          saved = structuredClone(youtubeUsage);
          for (const fn of changes) fn({ youtubeUsage: { newValue: saved } });
        }
      }
    }
  };
  const ctx = vm.createContext({ window, document, location, VTX, chrome, Date: Clock, URL, AbortController,
    CSSStyleSheet: class { replaceSync() {} }, MutationObserver: class { observe() {} disconnect() {} },
    performance: { now: () => now - start },
    setTimeout(fn, ms) { const id = Symbol(); timers.set(id, { fn, due: now + ms }); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  vm.runInContext(source('src/common/youtube-prefs.js'), ctx);
  Object.assign(VTX.youtubePrefs, {
    read: async () => prefs,
    onChange(fn) { prefListener = fn; return () => { prefListener = null; }; }
  });
  vm.runInContext(source('src/background/youtube-usage.js'), ctx);
  vm.runInContext(source('src/content/youtube-limits.js'), ctx);
  VTX.youtubeLimits.init();
  function elapse(ms) { now += ms; if (!video.paused && video.readyState >= 3) video.currentTime += ms / 1000; }
  return {
    document, video, timers, messages,
    get used() { return saved?.usedMs || 0; },
    get notice() { return document.documentElement.children.find(e => e.isConnected)?.shadow.children[0]; },
    get timerDelay() { return [...timers.values()][0]?.due - now; },
    settings(next) { prefs = next; prefListener(next); },
    navigate(path) { location.pathname = path; window.navigation.emit('currententrychange'); },
    visible(value) { document.hidden = !value; document.emit('visibilitychange'); },
    play() { video.paused = false; document.emit('play', video); document.emit('playing', video); },
    pause() { video.paused = true; document.emit('pause', video); },
    media(type) { document.emit(type, video); },
    hidePage() { window.emit('pagehide'); },
    restorePage() { window.emit('pageshow'); },
    tearDown() { VTX.youtubeLimits.teardown(); },
    videoChange() { videoListener?.(); },
    useSmallPlayer() { framingSelectsVideo = false; videoListener?.(); },
    elapse,
    fireNext() {
      const [id, timer] = [...timers.entries()].sort((a, b) => a[1].due - b[1].due)[0];
      elapse(Math.max(0, timer.due - now)); timers.delete(id); timer.fn();
    },
    reportFromOtherTab(startMs, endMs) {
      return new Promise(resolve => worker({ type: 'VTX_YT_USAGE', startMs, endMs },
        { frameId: 0, tab: { id: 2 }, url: 'https://m.youtube.com/watch?v=2' }, resolve));
    }
  };
}

const off = { dailyMinutes: 0, blockShorts: false };
const daily = { ...off, dailyMinutes: 1 };

test('a playing watch-page video counts even when it is too small for framing', async () => {
  const p = page('/watch', off);
  await settle();
  p.useSmallPlayer();
  p.play();
  p.settings(daily);
  await settle();
  p.elapse(8000);
  p.pause();
  await settle();
  assert.equal(p.used, 8000);
  p.play();
  p.fireNext();
  await settle();
  assert.equal(p.used, 60000);
  assert.equal(p.video.paused, true);
});

test('disabled controls and Shorts-only browsing make no usage requests', async () => {
  const p = page('/watch', off);
  await settle();
  p.play(); p.elapse(120000);
  assert.equal(p.messages.length, 0); assert.equal(p.timers.size, 0);
  p.settings({ ...off, blockShorts: true });
  assert.equal(p.video.paused, false);
  p.navigate('/shorts/abc');
  assert.equal(p.video.paused, true);
  assert.equal(p.notice.children[2].href, '/feed/subscriptions');
  p.play(); assert.equal(p.video.paused, true);
  p.navigate('/feed/subscriptions'); assert.equal(p.notice, undefined);
  p.play(); assert.equal(p.video.paused, false);
  assert.equal(p.messages.length, 0); assert.equal(p.timers.size, 0);
});

test('a minute includes visible playback and excludes waits, pauses, hidden and cached pages', async () => {
  const p = page('/watch', daily);
  await settle();
  p.play(); p.elapse(10000); p.visible(false); p.elapse(40000); p.visible(true);
  p.elapse(4000); p.video.readyState = 2; p.media('waiting'); p.elapse(9000);
  p.video.readyState = 4; p.media('playing'); p.elapse(1000); p.pause(); p.elapse(8000);
  p.play(); p.elapse(5000); p.hidePage(); p.elapse(30000); p.restorePage();
  await settle();
  assert.equal(p.used, 20000); assert.equal(p.timerDelay, 40000);
  p.fireNext(); await settle();
  assert.equal(p.used, 60000); assert.equal(p.video.paused, true);
  assert.equal(p.notice.children[0].textContent, 'Daily watch limit reached');
  p.notice.children.find(child => child.textContent === 'Stay on this page').emit('click');
  p.videoChange();
  assert.equal(p.notice, undefined);
  assert.equal(p.video.paused, true);
  p.play();
  assert.equal(p.video.paused, true);
  assert.equal(p.notice.children[0].textContent, 'Daily watch limit reached');
  p.settings({ ...daily, dailyMinutes: 2 });
  assert.equal(p.notice, undefined); assert.equal(p.video.paused, true); assert.equal(p.timers.size, 0);
});

test('concurrent windows share elapsed time and stop at the same deadline', async () => {
  const p = page('/live/abc', daily);
  await settle();
  p.play(); p.elapse(20000);
  // Another window started 10s earlier and overlapped this one for 20s.
  await p.reportFromOtherTab(noon - 10000, noon + 20000); await settle();
  assert.equal(p.messages.length, 1); assert.equal(p.timerDelay, 30000);
  p.fireNext(); await settle();
  assert.equal(p.used, 60000); assert.equal(p.video.paused, true);
});

test('crossing local midnight clears a reached limit without autoplay', async () => {
  const midnight = new Date(2026, 10, 25).getTime();
  const p = page('/watch', daily, midnight - 90000);
  await settle(); p.play(); p.fireNext(); await settle();
  assert.equal(p.video.paused, true); assert.equal(p.timerDelay, 30000);
  p.fireNext(); await settle();
  assert.equal(p.used, 0); assert.equal(p.notice, undefined); assert.equal(p.video.paused, true);
  p.play(); assert.equal(p.timerDelay, 60000);
  p.elapse(7000); p.tearDown(); await settle();
  assert.equal(p.used, 7000); assert.equal(p.timers.size, 0);
  const messageCount = p.messages.length;
  p.videoChange(); p.media('pause'); p.navigate('/shorts/123');
  assert.equal(p.messages.length, messageCount);
});
