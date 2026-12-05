/* Speed lock: keeps the active video at 2× until it is toggled off.
 *
 * YouTube's own hold-for-2× puts a "2×" badge over the top of the player and
 * lasts only as long as the hold. This sets the video element's speed
 * directly, so YouTube shows nothing, and it stays until the shortcut is
 * pressed again, the video changes, or someone picks another speed.
 */
(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  /* Re-injection: keep the existing instance (see video-finder.js). */
  if (VTX.speedLock) return;

  const LOCK_RATE = 2;
  /* When a hold ends, YouTube puts its own speed back. Speed changes during a
   * hold and for this long after one are undone; later ones end the lock. */
  const SETTLE_MS = 1500;
  /* How long the speed note stays up: the corner HUD's 700 ms plus 35%. */
  const NOTE_MS = 945;
  /* Copied from YouTube's .ytp-speedmaster-user-edu pill (www-player.css). */
  const NOTE_STYLE = [
    'position:fixed',
    'z-index:2147483647',
    'pointer-events:none',
    'transform:translateX(-50%)',
    'box-sizing:border-box',
    'display:block',
    'height:32px',
    'margin:0',
    'padding:6px 16px',
    'border-radius:18px',
    'background:rgba(0,0,0,0.6)',
    '-webkit-backdrop-filter:blur(16px)',
    'backdrop-filter:blur(16px)',
    'color:#eee',
    'font:500 14px/20px "YouTube Noto",Roboto,Arial,Helvetica,sans-serif',
    '-webkit-font-smoothing:antialiased',
    'white-space:nowrap',
    'opacity:0',
    'transition:opacity 200ms ease'
  ].join(';');

  let lock = null; // { video, base }
  let guardUntil = 0;
  let started = false;
  let videoChangeBound = false;
  let noteEl = null;
  let noteTimer = 0;

  function now() {
    return Date.now();
  }

  function activeVideo() {
    try {
      return VTX.videoFinder.getActiveVideo() || null;
    } catch (e) {
      return null;
    }
  }

  function settling() {
    const kb = VTX.keybinds;
    try {
      if (kb && kb.isHolding()) return true;
      if (kb && now() < kb.lastRelease() + SETTLE_MS) return true;
    } catch (e) {
      /* keybinds unavailable */
    }
    return now() < guardUntil;
  }

  function setRate(video, rate) {
    try {
      video.playbackRate = rate;
    } catch (e) {
      /* ignore */
    }
  }

  function onRateChange() {
    if (!lock) return;
    const video = lock.video;
    if (video.playbackRate === LOCK_RATE) return;
    if (settling()) setRate(video, LOCK_RATE);
    else release(false); // someone chose another speed: keep theirs
  }

  /* A new source resets the element's speed (YouTube reuses one element
   * between videos), so the lock ends with the video it was set on. */
  function onLoadStart() {
    release(false);
  }

  function engage(video, base) {
    lock = { video: video, base: base };
    guardUntil = now() + SETTLE_MS;
    try {
      video.addEventListener('ratechange', onRateChange);
      video.addEventListener('loadstart', onLoadStart);
    } catch (e) {
      /* ignore */
    }
    setRate(video, LOCK_RATE);
  }

  function release(restore) {
    const current = lock;
    if (!current) return;
    lock = null;
    try {
      current.video.removeEventListener('ratechange', onRateChange);
      current.video.removeEventListener('loadstart', onLoadStart);
    } catch (e) {
      /* ignore */
    }
    if (restore && current.video.isConnected) setRate(current.video, current.base);
  }

  /**
   * Called by the shortcut. `info.hold` is the speed and play state noted when
   * Space or the mouse went down, before YouTube's own 2× could kick in.
   * Returns { locked, rate } for the HUD, or null when nothing changed.
   */
  function toggle(info) {
    if (!started || (info && info.repeat)) return null;
    const video = activeVideo();
    if (lock && (lock.video === video || !video)) {
      const base = lock.base;
      release(true);
      return { locked: false, rate: base };
    }
    release(true); // a lock left on a player that is no longer active
    if (!video) return null;
    const held = info && info.hold && info.hold.video === video ? info.hold : null;
    let base = held ? held.rate : video.playbackRate;
    if (!(base > 0) || base === LOCK_RATE) base = 1;
    engage(video, base);
    return { locked: true, rate: LOCK_RATE };
  }

  function isLocked() {
    return !!lock;
  }

  /* The note goes where YouTube puts its own 2× pill: 20 px below the top of
   * the player, centred on it. In full screen it has to live inside the
   * full screen element, or the browser won't draw it. */
  function noteHost(video) {
    let fs = null;
    try {
      fs = document.fullscreenElement;
    } catch (e) {
      fs = null;
    }
    if (fs && String(fs.tagName).toLowerCase() === 'video') fs = null; // can't hold children
    let box = fs;
    if (!box && video) {
      try {
        box = (video.closest && video.closest('.html5-video-player')) || video.parentElement || video;
      } catch (e) {
        box = null;
      }
    }
    return { mount: fs || document.body || document.documentElement, box: box };
  }

  function showNote(text) {
    if (!started) return;
    try {
      const host = noteHost((lock && lock.video) || activeVideo());
      if (!noteEl) {
        noteEl = document.createElement('div');
        noteEl.style.cssText = NOTE_STYLE;
      }
      if (noteEl.parentNode !== host.mount) host.mount.appendChild(noteEl);
      const vw = window.innerWidth || 0;
      let left = vw / 2;
      let top = 0;
      if (host.box && typeof host.box.getBoundingClientRect === 'function') {
        const r = host.box.getBoundingClientRect();
        if (r.width > 0) left = Math.min(Math.max(r.left + r.width / 2, 0), vw || Infinity);
        top = Math.max(r.top, 0);
      }
      noteEl.style.left = Math.round(left) + 'px';
      noteEl.style.top = Math.round(top + 20) + 'px';
      noteEl.textContent = String(text);
      noteEl.style.opacity = '1';
      if (noteTimer) clearTimeout(noteTimer);
      noteTimer = setTimeout(function () {
        noteTimer = 0;
        if (noteEl) noteEl.style.opacity = '0';
      }, NOTE_MS);
    } catch (e) {
      /* ignore */
    }
  }

  function removeNote() {
    if (noteTimer) clearTimeout(noteTimer);
    noteTimer = 0;
    try {
      if (noteEl && noteEl.parentNode) noteEl.parentNode.removeChild(noteEl);
    } catch (e) {
      /* ignore */
    }
    noteEl = null;
  }

  function init() {
    if (started) return;
    started = true;
    if (videoChangeBound) return;
    try {
      VTX.videoFinder.onVideoChange(function (video) {
        /* Bound once for the life of the page; must stay inert while torn down. */
        if (!started || !lock || !video || lock.video === video) return;
        release(true);
      });
      videoChangeBound = true;
    } catch (e) {
      /* ignore */
    }
  }

  function teardown() {
    release(true);
    removeNote();
    started = false;
  }

  VTX.speedLock = {
    LOCK_RATE: LOCK_RATE,
    NOTE_MS: NOTE_MS,
    toggle: toggle,
    isLocked: isLocked,
    showNote: showNote,
    init: init,
    teardown: teardown
  };
})();
