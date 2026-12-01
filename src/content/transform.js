(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  /* Re-injection: keep the existing instance (see video-finder.js). */
  if (VTX.transform) return;

  const C = VTX.constants;

  const states = new WeakMap();
  const originalStyles = new WeakMap();
  const changeListeners = [];

  let getSettings = null;
  let styleObserver = null;
  let observedVideo = null;
  let transformedVideo = null;
  let applying = false;
  let started = false;
  let videoChangeBound = false;

  let hudEl = null;
  let hudTimer = 0;

  function settings() {
    let s = null;
    try {
      s = typeof getSettings === 'function' ? getSettings() : null;
    } catch (e) {
      s = null;
    }
    return s || C.DEFAULT_GLOBAL;
  }

  function activeVideo() {
    try {
      return VTX.videoFinder.getActiveVideo();
    } catch (e) {
      return null;
    }
  }

  function getState(video) {
    if (!video) return { scale: 1, x: 0, y: 0, baseY: 0 };
    let s = states.get(video);
    if (!s) {
      s = { scale: 1, x: 0, y: 0, baseY: 0 };
      states.set(video, s);
    }
    return s;
  }

  function isIdentity(s) {
    return s.scale === 1 && s.x === 0 && s.y === 0 && s.baseY === 0;
  }

  function transformString(s) {
    return 'translate(' + s.x + 'px, ' + (s.y + s.baseY) + 'px) scale(' + s.scale + ')';
  }

  function apply(video) {
    if (!video || !video.isConnected) return;
    if (transformedVideo && transformedVideo !== video) {
      const previous = transformedVideo;
      transformedVideo = null;
      observe(null);
      revert(previous);
      states.delete(previous);
    }
    const s = getState(video);
    const identity = isIdentity(s);
    applying = true;
    try {
      if (identity) {
        revert(video);
      } else {
        if (!originalStyles.has(video)) {
          originalStyles.set(video, {
            transform: video.style.getPropertyValue('transform'),
            transformPriority: video.style.getPropertyPriority('transform'),
            origin: video.style.getPropertyValue('transform-origin'),
            originPriority: video.style.getPropertyPriority('transform-origin')
          });
        }
        const want = transformString(s);
        if (video.style.getPropertyValue('transform') !== want) {
          video.style.setProperty('transform', want, 'important');
        }
        if (video.style.getPropertyValue('transform-origin') !== '50% 50%') {
          video.style.setProperty('transform-origin', '50% 50%', 'important');
        }
      }
    } catch (e) {
      /* site may have frozen the element */
    }
    applying = false;

    // Only a live transform is worth defending against the site's own writes.
    if (identity) {
      if (transformedVideo === video) transformedVideo = null;
      observe(null);
    } else {
      transformedVideo = video;
      observe(video);
    }
  }

  function reassert(video) {
    if (applying || !video) return;
    const s = states.get(video);
    if (!s || isIdentity(s)) return;
    let current = '';
    try {
      current = video.style.getPropertyValue('transform');
    } catch (e) {
      return;
    }
    if (current !== transformString(s)) apply(video);
  }

  function observe(video) {
    if (video === observedVideo) return;
    observedVideo = video;
    if (styleObserver) {
      try {
        styleObserver.disconnect();
      } catch (e) {
        /* ignore */
      }
      styleObserver = null;
    }
    if (!video) return;
    try {
      styleObserver = new MutationObserver(function () {
        reassert(video);
      });
      styleObserver.observe(video, { attributes: true, attributeFilter: ['style'] });
    } catch (e) {
      styleObserver = null;
    }
  }

  function emitUserChange() {
    for (let i = 0; i < changeListeners.length; i++) {
      try {
        changeListeners[i]();
      } catch (e) {
        /* never throw from listeners */
      }
    }
  }

  function clampScale(v) {
    if (!isFinite(v)) return 1;
    if (v < C.ZOOM_MIN) return C.ZOOM_MIN;
    if (v > C.ZOOM_MAX) return C.ZOOM_MAX;
    return v;
  }

  function snap(v) {
    return Math.abs(v - 1) < 0.01 ? 1 : v;
  }

  function zoomIn() {
    const v = activeVideo();
    if (!v) return;
    const s = getState(v);
    const step = Number(settings().zoomStep) || 0.1;
    s.scale = snap(clampScale(s.scale * (1 + step)));
    apply(v);
    emitUserChange();
  }

  function zoomOut() {
    const v = activeVideo();
    if (!v) return;
    const s = getState(v);
    const step = Number(settings().zoomStep) || 0.1;
    s.scale = snap(clampScale(s.scale / (1 + step)));
    apply(v);
    emitUserChange();
  }

  function move(dx, dy) {
    const v = activeVideo();
    if (!v) return;
    const s = getState(v);
    const step = Number(settings().moveStepPx) || 0;
    s.x += dx * step;
    s.y += dy * step;
    apply(v);
    emitUserChange();
  }

  function moveUp() {
    move(0, -1);
  }

  function moveDown() {
    move(0, 1);
  }

  function moveLeft() {
    move(-1, 0);
  }

  function moveRight() {
    move(1, 0);
  }

  function reset() {
    const v = activeVideo();
    if (!v) return;
    const s = getState(v);
    s.scale = 1;
    s.x = 0;
    s.y = 0;
    apply(v);
    emitUserChange();
  }

  /** Absolute framing, used by the popup's drag pad. */
  function setView(view) {
    const v = activeVideo();
    if (!v || !view) return null;
    const s = getState(v);
    const limit = 4 * Math.max(window.innerWidth, window.innerHeight);
    const bound = function (n, fallback) {
      return typeof n === 'number' && isFinite(n) ? Math.max(-limit, Math.min(limit, Math.round(n))) : fallback;
    };
    if (typeof view.scale === 'number') s.scale = snap(clampScale(view.scale));
    s.x = bound(view.x, s.x);
    s.y = bound(view.y, s.y);
    apply(v);
    emitUserChange();
    return s;
  }

  function setBaseY(video, px) {
    if (!video) return;
    const s = getState(video);
    const n = Number(px);
    s.baseY = isFinite(n) ? n : 0;
    if (video === activeVideo()) apply(video);
  }

  function onUserChange(cb) {
    if (typeof cb === 'function') changeListeners.push(cb);
  }

  function ensureHud() {
    if (hudEl && hudEl.isConnected) return hudEl;
    try {
      hudEl = document.createElement('div');
      hudEl.style.cssText = [
        'position:fixed',
        'top:18px',
        'left:18px',
        'z-index:2147483647',
        'pointer-events:none',
        'background:rgba(13,32,36,0.88)',
        'color:#eff6f1',
        'font:600 13px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif',
        'padding:9px 14px',
        'border-radius:999px',
        'border:1px solid rgba(90,209,214,0.4)',
        'font-variant-numeric:tabular-nums',
        'opacity:0',
        'transition:opacity 200ms ease',
        'margin:0',
        'letter-spacing:0.2px'
      ].join(';');
      (document.body || document.documentElement).appendChild(hudEl);
    } catch (e) {
      hudEl = null;
    }
    return hudEl;
  }

  function showHud(text) {
    const el = ensureHud();
    if (!el) return;
    try {
      el.textContent = String(text);
      el.style.opacity = '1';
      if (hudTimer) clearTimeout(hudTimer);
      hudTimer = setTimeout(function () {
        hudTimer = 0;
        if (hudEl) hudEl.style.opacity = '0';
      }, 700);
    } catch (e) {
      /* ignore */
    }
  }

  function init(settingsGetter) {
    if (typeof settingsGetter === 'function') getSettings = settingsGetter;
    if (started) return;
    started = true;
    if (videoChangeBound) return;
    try {
      VTX.videoFinder.onVideoChange(function (video) {
        /* Bound once for the life of the page; must stay inert while torn down. */
        if (!started) return;
        if (video) apply(video);
      });
      videoChangeBound = true;
    } catch (e) {
      /* ignore */
    }
  }

  function revert(video) {
    if (!video) return;
    const original = originalStyles.get(video);
    if (!original) return;
    try {
      if (original.transform) video.style.setProperty('transform', original.transform, original.transformPriority);
      else video.style.removeProperty('transform');
      if (original.origin) video.style.setProperty('transform-origin', original.origin, original.originPriority);
      else video.style.removeProperty('transform-origin');
      originalStyles.delete(video);
    } catch (e) {
      /* The player may have removed the element. */
    }
  }

  function teardown() {
    observe(null);
    const cur = activeVideo();
    revert(transformedVideo);
    if (transformedVideo) states.delete(transformedVideo);
    if (cur && cur !== transformedVideo) { revert(cur); states.delete(cur); }
    transformedVideo = null;
    if (hudTimer) {
      clearTimeout(hudTimer);
      hudTimer = 0;
    }
    if (hudEl) {
      try {
        if (hudEl.parentNode) hudEl.parentNode.removeChild(hudEl);
      } catch (e) {
        /* ignore */
      }
      hudEl = null;
    }
    /* `changeListeners` is deliberately kept: subscribers bind once for the
     * life of the page and never re-subscribe, and emitUserChange() only runs
     * from user actions that are themselves gated on a started module. */
    started = false;
  }

  VTX.transform = {
    zoomIn: zoomIn,
    zoomOut: zoomOut,
    moveUp: moveUp,
    moveDown: moveDown,
    moveLeft: moveLeft,
    moveRight: moveRight,
    reset: reset,
    setView: setView,
    setBaseY: setBaseY,
    getState: getState,
    onUserChange: onUserChange,
    showHud: showHud,
    init: init,
    teardown: teardown
  };
})();
