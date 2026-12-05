/* The on-screen note shown after a shortcut ("Zoom 110%", "2× speed locked").
 *
 * It copies YouTube's hold-for-2× pill and sits where that pill does: centred
 * 20 px below the top of the player. In full screen it lives inside the full
 * screen element, because the browser draws nothing outside it.
 */
(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  /* Re-injection: keep the existing instance (see video-finder.js). */
  if (VTX.hud) return;

  const DEFAULT_MS = 700;
  /* Copied from YouTube's .ytp-speedmaster-user-edu pill (www-player.css). */
  const STYLE = [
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
    'font-variant-numeric:tabular-nums',
    'white-space:nowrap',
    'opacity:0',
    'transition:opacity 200ms ease'
  ].join(';');

  let el = null;
  let timer = 0;

  function activeVideo() {
    try {
      return VTX.videoFinder.getActiveVideo() || null;
    } catch (e) {
      return null;
    }
  }

  function host(video) {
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

  /** Show `text` for `ms` (700 by default), replacing any note already up. */
  function show(text, ms) {
    try {
      const where = host(activeVideo());
      if (!el) {
        el = document.createElement('div');
        el.style.cssText = STYLE;
      }
      if (el.parentNode !== where.mount) where.mount.appendChild(el);
      const vw = window.innerWidth || 0;
      let left = vw / 2;
      let top = 0;
      if (where.box && typeof where.box.getBoundingClientRect === 'function') {
        const r = where.box.getBoundingClientRect();
        if (r.width > 0) left = Math.min(Math.max(r.left + r.width / 2, 0), vw || Infinity);
        top = Math.max(r.top, 0);
      }
      el.style.left = Math.round(left) + 'px';
      el.style.top = Math.round(top + 20) + 'px';
      el.textContent = String(text);
      el.style.opacity = '1';
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = 0;
        if (el) el.style.opacity = '0';
      }, ms > 0 ? ms : DEFAULT_MS);
    } catch (e) {
      /* ignore */
    }
  }

  function teardown() {
    if (timer) clearTimeout(timer);
    timer = 0;
    try {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    } catch (e) {
      /* ignore */
    }
    el = null;
  }

  VTX.hud = { DEFAULT_MS: DEFAULT_MS, show: show, teardown: teardown };
})();
