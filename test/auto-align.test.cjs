const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const source = readFileSync(require.resolve('../src/content/auto-align.js'), 'utf8');

function player(hostname, profile = { topInset: 30 }) {
  const document = new EventTarget();
  const window = Object.assign(new EventTarget(), { innerWidth: 1000, innerHeight: 800 });
  const state = { x: 0, y: 0, baseY: 0, scale: 1 };
  const layout = { top: 20, width: 640, height: 480, reads: 0 };
  const video = Object.assign(new EventTarget(), {
    isConnected: true, paused: true, readyState: 4, videoWidth: 1920, videoHeight: 1080,
    currentSrc: 'movie', contains: node => node === video,
    getBoundingClientRect() {
      layout.reads++;
      return { width: layout.width, height: layout.height, top: layout.top + state.y + state.baseY };
    }
  });

  let active = null;
  let videoChange;
  let userChange;
  const displayListeners = [];
  let now = 100000;
  let handle = 0;
  const tasks = new Map();
  const schedule = (cb, delay) => {
    tasks.set(++handle, { cb, at: now + delay });
    return handle;
  };
  function advance(ms) {
    const end = now + ms;
    let count = 0;
    for (;;) {
      const task = [...tasks].sort((a, b) => a[1].at - b[1].at)[0];
      if (!task || task[1].at > end) break;
      assert.ok(++count <= 100, 'callbacks must settle');
      tasks.delete(task[0]);
      now = task[1].at;
      task[1].cb();
    }
    now = end;
  }

  const reads = { pixels: 0, tainted: false };
  document.createElement = tag => {
    assert.equal(tag, 'canvas');
    // A canvas that has drawn a cross-origin frame remains tainted for life.
    let tainted = false;
    return { getContext: () => ({
      drawImage() { tainted ||= reads.tainted; },
      getImageData(_x, _y, w, h) {
        reads.pixels++;
        if (tainted) throw new DOMException('Cross-origin video', 'SecurityError');
        const pixels = new Uint8ClampedArray(w * h * 4).fill(255);
        pixels.fill(0, 0, w * 6 * 4);
        return { data: pixels };
      }
    }) };
  };

  const VTX = {
    videoFinder: { getActiveVideo: () => active, onVideoChange: cb => { videoChange = cb; } },
    transform: {
      getState: () => state,
      setBaseY: (_v, px) => { state.baseY = px; },
      onUserChange: cb => { userChange = cb; }
    },
    displays: {
      current: () => profile,
      onChange(cb) {
        displayListeners.push(cb);
        return () => displayListeners.splice(displayListeners.indexOf(cb), 1);
      }
    }
  };
  runInNewContext(source, {
    document, window, location: { hostname, pathname: '/watch' }, VTX,
    Date: { now: () => now }, setTimeout: schedule, clearTimeout: id => tasks.delete(id),
    requestAnimationFrame: cb => schedule(cb, 16), cancelAnimationFrame: id => tasks.delete(id),
    getComputedStyle: () => ({ objectFit: 'contain' })
  });
  VTX.autoAlign.init();
  VTX.autoAlign.setEnabled(true);
  return { document, window, video, state, layout, advance, tasks, reads, displayListeners, align: VTX.autoAlign,
    setVideo(v) { active = v; videoChange(v); },
    pan(y) { state.y = y; userChange(); }
  };
}

test('auto-align sleeps with no video and after a YouTube player settles', () => {
  const p = player('www.youtube.com');
  assert.equal(p.tasks.size, 0);
  p.setVideo(p.video);
  p.advance(100);
  // A 640 × 360 picture inside a 640 × 480 player has 60 pixels of letterbox above it.
  assert.equal(p.state.baseY, -60);
  assert.equal(p.tasks.size, 0);

  p.video.paused = false;
  p.video.dispatchEvent(new Event('playing'));
  p.advance(100);
  const settled = p.layout.reads;
  p.advance(60000);
  assert.equal(p.layout.reads, settled);
  assert.equal(p.reads.pixels, 0);
  assert.equal(p.tasks.size, 0);

  p.document.fullscreenElement = p.video;
  p.document.dispatchEvent(new Event('fullscreenchange'));
  p.advance(500);
  assert.equal(p.layout.top + p.state.baseY + 60, 30);
  p.layout.top = 45;
  p.video.dispatchEvent(new Event('transitionend'));
  p.advance(100);
  assert.equal(p.layout.top + p.state.baseY + 60, 30);
  p.pan(17);
  p.advance(100);
  assert.equal(p.layout.top + p.state.baseY + p.state.y + 60, 47);

  p.document.dispatchEvent(new Event('fullscreenchange'));
  p.document.hidden = true;
  p.document.dispatchEvent(new Event('visibilitychange'));
  p.video.dispatchEvent(new Event('seeked'));
  assert.equal(p.tasks.size, 0);
  p.layout.width = 320;
  p.document.hidden = false;
  p.document.dispatchEvent(new Event('visibilitychange'));
  p.advance(100);
  assert.equal(p.layout.top + p.state.baseY + 150, 30);
  p.align.teardown();
  assert.equal(p.state.baseY, 0);
  assert.equal(p.tasks.size, 0);
  assert.equal(p.displayListeners.length, 0);
});

test('visible playback supplies baked-bar samples, with no wakeup after pause, hiding or removal', () => {
  const p = player('example.com');
  p.video.paused = false;
  p.setVideo(p.video);
  p.advance(10000);
  // Six of 54 rows in a 360 px frame add 40 px to the 60 px letterbox.
  assert.equal(p.state.baseY, -100);
  assert.equal(p.tasks.size, 1);
  p.video.paused = true;
  p.video.dispatchEvent(new Event('pause'));
  assert.equal(p.tasks.size, 0);
  const settled = p.reads.pixels;
  p.advance(60000);
  assert.equal(p.reads.pixels, settled);
  p.video.paused = false;
  p.video.dispatchEvent(new Event('playing'));
  p.document.hidden = true;
  p.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(p.tasks.size, 0);
  p.document.hidden = false;
  p.document.dispatchEvent(new Event('visibilitychange'));
  p.advance(100);
  assert.equal(p.tasks.size, 1);
  p.video.isConnected = false;
  p.setVideo(null);
  assert.equal(p.tasks.size, 0);
});

test('a tainted video stops sampling until a readable source replaces it', () => {
  const p = player('example.com');
  p.video.paused = false;
  p.reads.tainted = true;
  p.setVideo(p.video);
  p.advance(60000);
  assert.equal(p.reads.pixels, 1);
  assert.equal(p.tasks.size, 0);
  p.reads.tainted = false;
  p.video.currentSrc = 'next';
  p.video.dispatchEvent(new Event('loadeddata'));
  p.advance(10000);
  assert.equal(p.state.baseY, -100);
  assert.equal(p.tasks.size, 1);
  p.video.dispatchEvent(new Event('waiting'));
  assert.equal(p.tasks.size, 0);
});

/* A notched 16-inch MacBook Pro: the display is 1728 × 1117 with a 34 px
 * notch inset, and a 16:9 YouTube picture is 1728 × 972. */
function notchedFullscreen(viewportHeight) {
  const p = player('www.youtube.com', { width: 1728, height: 1117, topInset: 34, letterboxTop16x9: 72.5 });
  p.window.innerWidth = 1728;
  p.window.innerHeight = viewportHeight;
  p.layout.width = 1728;
  p.layout.height = 972;
  p.layout.top = (viewportHeight - 972) / 2;
  p.document.fullscreenElement = p.video;
  p.setVideo(p.video);
  p.advance(500);
  return p.layout.top + p.state.baseY;
}

test('full screen that covers the notch lands the picture just below it', () => {
  assert.equal(notchedFullscreen(1117), 34);
});

test('full screen that already sits below the notch lands the picture at the top', () => {
  // Brave on macOS can stop full screen below the camera: 1117 − 33 = 1084.
  assert.equal(notchedFullscreen(1084), 0);
});
