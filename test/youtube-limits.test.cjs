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
  initialPrefs = { warnMinutes: 0, timer: 'off', extensionWait: 0, ...initialPrefs };
  let now = start;
  let record = { v: 2, now: initialPrefs, next: null, nextFrom: 0 };
  let prefListener;
  let worker;
  let videoListener;
  let framingSelectsVideo = true;
  let saved;
  let workerGone = false;
  let held = null;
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
    style = {};
    append(...children) { for (const child of children) { child.isConnected = true; this.children.push(child); } }
    get textContent() { return this.text || ''; }
    set textContent(value) { this.text = value; this.children = []; }
    focus() {}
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
  video.play = () => { video.paused = false; document.emit('play', video); document.emit('playing', video); };
  document.querySelectorAll = () => [video];
  const window = new Target();
  window.top = window;
  window.navigation = new Target();
  const player = new Element('div');
  video.parentElement = player;
  let mainPlayer = true;
  video.closest = () => player;
  document.querySelector = () => mainPlayer ? video : null;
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
        if (workerGone) throw new Error('Extension context invalidated.');
        messages.push(message);
        if (held) { held.push(() => worker(message, { frameId: 0, tab: { id: 1 }, url: 'https://www.youtube.com' + location.pathname }, reply)); return; }
        worker(message, { frameId: 0, tab: { id: 1 }, url: 'https://www.youtube.com' + location.pathname }, reply);
      }
    },
    storage: {
      sync: { get: async () => ({ youtubeLimits: structuredClone(record) }) },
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
    URLSearchParams, setInterval: () => 0, clearInterval() {},
    setTimeout(fn, ms) { const id = Symbol(); timers.set(id, { fn, due: now + ms }); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  vm.runInContext(source('src/common/limits.js'), ctx);
  Object.assign(VTX.limits, {
    onChange(fn) { prefListener = fn; return () => { prefListener = null; }; }
  });
  vm.runInContext(source('src/background/youtube-usage.js'), ctx);
  vm.runInContext(source('src/content/limit-overlay.js'), ctx);
  vm.runInContext(source('src/content/youtube-limits.js'), ctx);
  VTX.youtubeLimits.init();
  function elapse(ms) { now += ms; if (!video.paused && video.readyState >= 3) video.currentTime += ms / 1000; }
  return {
    document, video, timers, messages,
    get used() { return saved?.usedMs || 0; },
    get notice() {
      const body = document.documentElement.children.find(e => e.isConnected)?.shadow.children[0].children[1];
      if (!body) return undefined;
      const [title, detail, meter, actions] = body.children;
      return { title: title.textContent, detail: detail.textContent, meter: meter.hidden ? '' : meter.children[1].textContent,
        actions: actions.children, labels: actions.children.map(a => a.textContent) };
    },
    press(label) {
      const action = this.notice.actions.find(a => a.textContent.startsWith(label));
      assert.ok(action, label + ' not in ' + this.notice.labels);
      action.emit('click');
    },
    get toast() {
      const t = player.children.find(e => e.isConnected)?.shadow.children[0].children[1];
      return t && !t.hidden ? t.textContent : undefined;
    },
    get pill() {
      const t = player.children.find(e => e.isConnected)?.shadow.children[0].children[0];
      return t && !t.hidden ? t.textContent : undefined;
    },
    get timerDelay() { return [...timers.values()][0]?.due - now; },
    settings(next) { record = { v: 2, now: { ...initialPrefs, ...next }, next: null, nextFrom: 0 }; prefListener(record); },
    schedule(next, nextFrom) { record = { ...record, next: { ...initialPrefs, ...next }, nextFrom }; prefListener(record); },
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
    preview() { mainPlayer = false; },
    holdWorker() { held = []; },
    releaseWorker() { const queue = held; held = null; queue.forEach(fn => fn()); },
    killWorker() { workerGone = true; },
    get saved() { return saved; },
    set saved(day) { saved = day; },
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

const off = { daily: false, shorts: 'allow', extensions: 0 };
const daily = { ...off, daily: true, minutes: Array(7).fill(1) };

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
  p.settings({ ...off, shorts: 'block' });
  assert.equal(p.video.paused, false);
  p.navigate('/shorts/abc');
  assert.equal(p.video.paused, true);
  assert.equal(p.notice.actions[0].href, '/feed/subscriptions');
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
  assert.equal(p.notice.title, 'That\'s your YouTube time for today');
  p.press('I\'m done');
  p.videoChange();
  assert.equal(p.notice, undefined);
  assert.equal(p.video.paused, true);
  p.play();
  assert.equal(p.video.paused, true);
  assert.equal(p.notice.title, 'That\'s your YouTube time for today');
  p.settings({ ...daily, minutes: Array(7).fill(2) });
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

test('an extension resumes the video for exactly its minutes, then the limit returns', async () => {
  const p = page('/watch', { ...daily, extensions: 1, extensionMinutes: 5 });
  await settle();
  p.play(); p.fireNext(); await settle();
  assert.equal(p.video.paused, true);
  p.press('Watch 5 more min (1 left)'); await settle();
  assert.equal(p.notice, undefined);
  assert.equal(p.video.paused, false);
  for (let i = 0; i < 5; i++) { p.fireNext(); await settle(); }
  assert.equal(p.used, 6 * 60000);
  assert.equal(p.video.paused, true);
  assert.ok(!p.notice.labels.some(label => label.startsWith('Watch')));
});

test('an extension with a wait does nothing on the first press', async () => {
  const p = page('/watch', { ...daily, extensions: 1, extensionMinutes: 5, extensionWait: 10 });
  await settle();
  p.play(); p.fireNext(); await settle();
  p.press('Watch 5 more min'); await settle();
  assert.equal(p.video.paused, true);
  assert.ok(p.notice.labels.includes('Wait 10 s'));
  assert.ok(!p.messages.some(m => m.type === 'VTX_YT_EXTEND'));
});

test('Shorts can have a smaller allowance while regular videos keep playing', async () => {
  const p = page('/shorts/a', { ...off, shorts: 'limit', shortsMinutes: 1, extensions: 0 });
  await settle();
  p.play(); p.fireNext(); await settle();
  assert.equal(p.video.paused, true);
  assert.equal(p.notice.title, 'No more Shorts today');
  p.navigate('/watch'); await settle();
  assert.equal(p.notice, undefined);
  p.play(); p.elapse(5 * 60000);
  assert.equal(p.video.paused, false);
  p.navigate('/shorts/b'); await settle();
  assert.equal(p.video.paused, true);
});

test('time on a regular video never counts as Shorts after swiping between them', async () => {
  const p = page('/watch', { ...off, shorts: 'limit', shortsMinutes: 1 });
  await settle();
  p.play(); p.elapse(50000); p.navigate('/shorts/a'); await settle();
  p.elapse(20000); p.pause(); await settle();
  const shorts = p.messages.filter(m => m.shorts).map(m => m.endMs - m.startMs);
  assert.deepEqual(shorts, [20000]);
  assert.equal(p.used, 70000);
});

test('bedtime pauses at its start, stays through midnight and lifts in the morning', async () => {
  const start = new Date(2026, 10, 24, 22, 58).getTime();
  const p = page('/watch', { ...off, bedtime: true, bedStart: 23 * 60, bedEnd: 7 * 60 }, start);
  await settle();
  p.play(); p.fireNext(); await settle();
  assert.equal(p.video.paused, false);
  p.fireNext(); await settle();
  assert.equal(p.video.paused, true);
  assert.equal(p.notice.title, 'Bedtime');
  assert.equal(p.timerDelay, 60 * 60000);
  p.fireNext(); await settle();
  assert.equal(p.notice.title, 'Bedtime');
  assert.equal(p.timerDelay, 7 * 60 * 60000);
  p.fireNext(); await settle();
  assert.equal(p.notice, undefined);
  assert.equal(p.video.paused, true);
});

test('a break is due after continuous watching, and a five minute gap restarts it', async () => {
  const p = page('/watch', { ...off, breakEvery: 2 });
  await settle();
  p.play(); p.fireNext(); await settle();
  p.pause(); p.elapse(5 * 60000); await settle();
  p.play(); p.fireNext(); await settle();
  assert.equal(p.video.paused, false);
  p.fireNext(); await settle();
  assert.equal(p.video.paused, true);
  assert.equal(p.notice.title, 'Time for a break');
  p.press('Keep watching'); await settle();
  assert.equal(p.video.paused, false);
  p.fireNext(); await settle();
  assert.equal(p.video.paused, false);
  p.fireNext(); await settle();
  assert.equal(p.notice.title, 'Time for a break');
  p.press('Take a break');
  assert.equal(p.notice, undefined);
  p.elapse(60000); p.play();
  assert.equal(p.video.paused, true);
  p.press('Take a break'); p.elapse(5 * 60000); p.play();
  assert.equal(p.video.paused, false);
});

test('the current video can finish once, and the next one is stopped', async () => {
  const p = page('/watch', { ...daily, finishMinutes: 10 });
  p.video.duration = 60 + 240;
  await settle();
  p.play(); p.fireNext(); await settle();
  assert.equal(p.video.paused, true);
  p.press('Finish this video (4 min)'); await settle();
  assert.equal(p.video.paused, false);
  for (let i = 0; i < 4; i++) { p.fireNext(); await settle(); }
  assert.equal(p.video.paused, false);
  p.video.paused = true; p.video.ended = true; p.media('ended'); await settle();
  p.video.ended = false; p.video.currentTime = 0; p.play(); await settle();
  assert.equal(p.video.paused, true);
  assert.ok(!p.notice.labels.some(label => label.startsWith('Finish')));
});

test('autoplaying another video ends the finish allowance', async () => {
  const p = page('/watch', { ...daily, finishMinutes: 10 });
  p.video.duration = 300;
  await settle();
  p.play(); p.fireNext(); await settle();
  p.press('Finish this video'); await settle();
  p.navigate('/live/next');
  assert.equal(p.video.paused, true);
});

test('warnings appear at the chosen mark and again at one minute', async () => {
  const p = page('/watch', { ...off, daily: true, minutes: Array(7).fill(4), warnMinutes: 3 });
  await settle();
  p.play();
  assert.equal(p.toast, undefined);
  p.fireNext(); await settle();
  assert.equal(p.toast, '3 minutes left');
  // The first message clears itself after seven seconds.
  p.fireNext(); await settle();
  assert.equal(p.toast, undefined);
  p.fireNext(); await settle();
  p.fireNext(); await settle();
  assert.equal(p.used, 180000);
  assert.equal(p.toast, '1 minute left');
});

test('the countdown shows only near the end unless it is set to always', async () => {
  const p = page('/watch', { ...off, daily: true, minutes: Array(7).fill(30), timer: 'ending' });
  await settle();
  p.play();
  assert.equal(p.pill, undefined);
  p.settings({ ...off, daily: true, minutes: Array(7).fill(30), timer: 'always' });
  assert.equal(p.pill, '30 min left');
  p.settings({ ...off, daily: true, minutes: Array(7).fill(9), timer: 'ending' });
  assert.equal(p.pill, '9 min left');
  p.settings({ ...off, timer: 'always', history: true });
  assert.equal(p.pill, undefined);
});

test('a loosened limit waiting for midnight takes effect in an open tab', async () => {
  const midnight = new Date(2026, 10, 25).getTime();
  const p = page('/watch', { ...daily, lock: true }, midnight - 90000);
  await settle();
  p.schedule({ ...off }, midnight);
  p.play(); p.fireNext(); await settle();
  assert.equal(p.video.paused, true);
  p.fireNext(); await settle();
  assert.equal(p.notice, undefined);
  p.play(); p.elapse(10 * 60000);
  assert.equal(p.video.paused, false);
  assert.equal(p.timers.size, 0);
});

test('opening a page while an extension is running never interrupts it', async () => {
  const p = page('/watch', { ...off, daily: true, minutes: Array(7).fill(0) });
  p.saved = {
    key: '2026-11-24', dayStartMs: new Date(2026, 10, 24).getTime(), nextResetMs: new Date(2026, 10, 25).getTime(),
    usedMs: 60000, compactedThroughMs: new Date(2026, 10, 24).getTime(), intervals: [[noon - 60000, noon]], bonusMs: 5 * 60000, extensions: 1
  };
  p.holdWorker();
  p.play();
  await settle();
  assert.equal(p.video.paused, false);
  p.releaseWorker();
  await settle();
  assert.equal(p.video.paused, false);
  assert.equal(p.notice, undefined);
});

test('a page opened during bedtime gets the card and no false warning', async () => {
  const start = new Date(2026, 10, 24, 23, 30).getTime();
  const p = page('/watch', { ...off, warnMinutes: 5, bedtime: true, bedStart: 23 * 60, bedEnd: 7 * 60 }, start);
  p.holdWorker();
  p.play();
  await settle();
  assert.equal(p.toast, undefined);
  assert.ok(p.timerDelay > 1000);
  p.releaseWorker();
  await settle();
  assert.equal(p.notice.title, 'Bedtime');
  assert.equal(p.toast, undefined);
});

test('a dismissed bedtime card stays dismissed over midnight', async () => {
  const start = new Date(2026, 10, 24, 23, 58).getTime();
  const p = page('/watch', { ...off, bedtime: true, bedStart: 23 * 60, bedEnd: 7 * 60 }, start);
  await settle();
  p.press('I\'m done');
  p.fireNext(); await settle();
  assert.equal(p.notice, undefined);
  p.play();
  assert.equal(p.notice.title, 'Bedtime');
});

test('an orphaned tab keeps its own count without spinning', async () => {
  const start = new Date(2026, 10, 24, 22, 59).getTime();
  const p = page('/watch', { ...daily, bedtime: true, bedStart: 23 * 60, bedEnd: 7 * 60 }, start);
  p.killWorker();
  await settle();
  p.play();
  assert.ok(p.timerDelay > 1000);
  p.fireNext();
  assert.equal(p.video.paused, true);
  assert.equal(p.notice.title, 'Bedtime');
  p.fireNext();
  assert.equal(p.notice.title, 'Bedtime');
  assert.ok(p.timerDelay > 1000);
});

test('pausing while finishing a video does not use up the allowance', async () => {
  const p = page('/watch', { ...daily, finishMinutes: 10 });
  p.video.duration = 60 + 240;
  await settle();
  p.play(); p.fireNext(); await settle();
  p.press('Finish this video'); await settle();
  p.fireNext(); await settle();
  p.pause(); p.elapse(20 * 60000); p.play(); await settle();
  for (let i = 0; i < 3; i++) { p.fireNext(); await settle(); }
  assert.equal(p.video.paused, false);
  p.fireNext(); await settle();
  assert.equal(p.video.paused, true);
});

test('continuous watching across midnight still earns a break on time', async () => {
  const midnight = new Date(2026, 10, 25).getTime();
  const p = page('/watch', { ...off, breakEvery: 3 }, midnight - 2 * 60000);
  await settle();
  p.play();
  p.fireNext(); await settle();
  p.fireNext(); await settle();
  assert.equal(p.video.paused, false);
  p.fireNext(); await settle();
  assert.equal(p.notice.title, 'Time for a break');
});

test('the miniplayer is limited too, and feed previews are not', async () => {
  const p = page('/watch', daily);
  await settle();
  p.play(); p.elapse(30000);
  p.navigate('/'); await settle();
  p.fireNext(); await settle();
  assert.equal(p.used, 60000);
  assert.equal(p.video.paused, true);
  p.press('I\'m done');
  assert.equal(p.notice, undefined);
  p.play();
  assert.equal(p.video.paused, true);
  p.navigate('/feed/subscriptions');
  assert.equal(p.notice, undefined);
  p.preview(); p.play(); p.elapse(30000); await settle();
  assert.equal(p.video.paused, false);
  assert.equal(p.used, 60000);
});

test('a day set to no YouTube offers no way to keep watching', async () => {
  const p = page('/watch', { ...off, daily: true, minutes: Array(7).fill(0), extensions: 3, finishMinutes: 30 });
  p.video.duration = 60;
  p.play();
  await settle();
  assert.equal(p.notice.title, 'No YouTube today');
  assert.deepEqual(p.notice.labels, ['I\'m done']);
});

test('a Shorts block that ends at midnight lifts on its own', async () => {
  const midnight = new Date(2026, 10, 25).getTime();
  const p = page('/shorts/a', { ...off, shorts: 'block', lock: true }, midnight - 60000);
  await settle();
  p.schedule({ ...off }, midnight);
  assert.equal(p.notice.title, 'Shorts are blocked');
  p.fireNext();
  assert.equal(p.notice, undefined);
});
