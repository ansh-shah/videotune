(function () {
  'use strict';

  var VTX = (globalThis.VTX = globalThis.VTX || {});

  /* Re-injection: keep the existing instance (see video-finder.js). */
  if (VTX.cursorHide) return;

  var STYLE_ID = 'vtx-cursor-hide-style';
  var HTML_CLASS = 'vtx-cursor-hidden';
  var CSS_TEXT =
    'html.' + HTML_CLASS + ', html.' + HTML_CLASS + ' * { cursor: none !important; }';

  var JITTER_PX = 3;
  var MAX_ANCESTORS = 6;
  var DEFAULT_IDLE_MS = 2000;

  var getSettings = null;
  var enabled = false;
  var started = false;

  var hidden = false;
  var idleTimer = 0;
  var frameId = 0;

  // Last accepted (non-jitter) pointer position, in client coordinates.
  var lastX = null;
  var lastY = null;

  // Bounds of the active video, re-read lazily after an invalidating event.
  var rectVideo = null;
  var rectBox = null;

  var moveBound = false;
  var globalsBound = false;
  var videoChangeBound = false;

  // Elements that currently carry our inline cursor override, with their
  // previous inline value/priority so we can restore exactly what was there.
  var inlineTouched = [];

  function idleMs() {
    var ms = DEFAULT_IDLE_MS;
    try {
      var s = getSettings ? getSettings() : null;
      if (s && typeof s.cursorIdleMs === 'number' && isFinite(s.cursorIdleMs) && s.cursorIdleMs > 0) {
        ms = s.cursorIdleMs;
      }
    } catch (e) {
      /* fall back to default */
    }
    return ms;
  }

  function activeVideo() {
    try {
      if (VTX.videoFinder && typeof VTX.videoFinder.getActiveVideo === 'function') {
        return VTX.videoFinder.getActiveVideo();
      }
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  function ensureStyle() {
    try {
      var doc = document;
      if (!doc) return;
      var existing = doc.getElementById(STYLE_ID);
      if (existing && existing.isConnected) return;
      var parent = doc.head || doc.documentElement;
      if (!parent) return;
      var style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = CSS_TEXT;
      parent.appendChild(style);
    } catch (e) {
      /* ignore */
    }
  }

  function removeStyle() {
    try {
      var existing = document.getElementById(STYLE_ID);
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    } catch (e) {
      /* ignore */
    }
  }

  function applyInlineHide() {
    var video = activeVideo();
    if (!video) return;
    var el = video;
    var count = 0;
    // The video itself plus up to MAX_ANCESTORS ancestors. The injected sheet
    // already outranks author rules, so only inline cursors need overriding.
    while (el && count <= MAX_ANCESTORS) {
      try {
        if (el.style && typeof el.style.setProperty === 'function' &&
            el.style.getPropertyValue('cursor') !== '') {
          inlineTouched.push({
            el: el,
            value: el.style.getPropertyValue('cursor'),
            priority: el.style.getPropertyPriority('cursor')
          });
          el.style.setProperty('cursor', 'none', 'important');
        }
      } catch (e) {
        /* ignore this element */
      }
      el = el.parentElement;
      count++;
    }
  }

  function restoreInline() {
    var list = inlineTouched;
    inlineTouched = [];
    for (var i = list.length - 1; i >= 0; i--) {
      var rec = list[i];
      try {
        var st = rec.el && rec.el.style;
        if (!st) continue;
        if (rec.value) {
          st.setProperty('cursor', rec.value, rec.priority || '');
        } else {
          st.removeProperty('cursor');
        }
      } catch (e) {
        /* ignore this element */
      }
    }
  }

  function clearIdleTimer() {
    if (idleTimer) {
      try {
        clearTimeout(idleTimer);
      } catch (e) {
        /* ignore */
      }
      idleTimer = 0;
    }
  }

  function hide() {
    if (hidden) return;
    hidden = true;
    ensureStyle();
    try {
      if (document.documentElement) {
        document.documentElement.classList.add(HTML_CLASS);
      }
    } catch (e) {
      /* ignore */
    }
    applyInlineHide();
  }

  function unhide() {
    if (!hidden && inlineTouched.length === 0) return;
    hidden = false;
    try {
      if (document.documentElement) {
        document.documentElement.classList.remove(HTML_CLASS);
      }
    } catch (e) {
      /* ignore */
    }
    restoreInline();
  }

  function invalidateRect() {
    rectVideo = null;
    rectBox = null;
  }

  function videoRect() {
    var video = activeVideo();
    if (!video) {
      invalidateRect();
      return null;
    }
    if (video !== rectVideo || !rectBox) {
      try {
        rectBox = video.getBoundingClientRect();
      } catch (e) {
        rectBox = null;
      }
      rectVideo = rectBox ? video : null;
    }
    return rectBox;
  }

  function pointerOverActiveVideo() {
    if (lastX === null || lastY === null) return false;
    var r = videoRect();
    if (!r || (r.width <= 0 && r.height <= 0)) return false;
    return lastX >= r.left && lastX <= r.right && lastY >= r.top && lastY <= r.bottom;
  }

  function inFullscreen() {
    try {
      return !!document.fullscreenElement;
    } catch (e) {
      return false;
    }
  }

  function restartIdleTimer() {
    clearIdleTimer();
    try {
      idleTimer = setTimeout(function () {
        idleTimer = 0;
        if (!enabled) return;
        try {
          hide();
        } catch (e) {
          /* never throw from a timer */
        }
      }, idleMs());
    } catch (e) {
      idleTimer = 0;
    }
  }

  // Deferred half of the move handler: at most one layout read per frame.
  function processMove() {
    if (!enabled) return;

    unhide();

    if (pointerOverActiveVideo() || inFullscreen()) {
      restartIdleTimer();
    } else {
      clearIdleTimer();
    }
  }

  function onFrame() {
    frameId = 0;
    try {
      processMove();
    } catch (e) {
      /* never throw from a frame callback */
    }
  }

  function cancelFrame() {
    if (frameId) {
      try {
        cancelAnimationFrame(frameId);
      } catch (e) {
        /* ignore */
      }
      frameId = 0;
    }
  }

  function onMouseMove(event) {
    try {
      if (!enabled) return;
      if (!event) return;

      var x = event.clientX;
      var y = event.clientY;
      if (typeof x !== 'number' || typeof y !== 'number') return;

      if (lastX !== null && lastY !== null) {
        var dx = x - lastX;
        var dy = y - lastY;
        // Sub-threshold jitter is not real movement: don't unhide, don't restart.
        if (Math.abs(dx) < JITTER_PX && Math.abs(dy) < JITTER_PX) return;
      }

      lastX = x;
      lastY = y;

      if (frameId) return;
      try {
        frameId = requestAnimationFrame(onFrame);
      } catch (e) {
        frameId = 0;
        processMove();
      }
    } catch (e) {
      /* never throw from a listener */
    }
  }

  var onInvalidate = function () {
    invalidateRect();
  };

  function bindMove() {
    if (moveBound) return;
    moveBound = true;
    try {
      window.addEventListener('mousemove', onMouseMove, { capture: true, passive: true });
    } catch (e) {
      try {
        window.addEventListener('mousemove', onMouseMove, true);
      } catch (e2) {
        moveBound = false;
      }
    }
  }

  function unbindMove() {
    if (!moveBound) return;
    moveBound = false;
    try {
      window.removeEventListener('mousemove', onMouseMove, true);
    } catch (e) {
      /* ignore */
    }
  }

  function bindGlobals() {
    if (globalsBound) return;
    globalsBound = true;
    try {
      window.addEventListener('resize', onInvalidate, true);
      window.addEventListener('scroll', onInvalidate, { capture: true, passive: true });
      document.addEventListener('fullscreenchange', onInvalidate, true);
    } catch (e) {
      /* ignore */
    }
    if (!videoChangeBound) {
      try {
        if (VTX.videoFinder && typeof VTX.videoFinder.onVideoChange === 'function') {
          VTX.videoFinder.onVideoChange(onInvalidate);
          videoChangeBound = true;
        }
      } catch (e) {
        /* ignore */
      }
    }
  }

  function unbindGlobals() {
    if (!globalsBound) return;
    globalsBound = false;
    try {
      window.removeEventListener('resize', onInvalidate, true);
    } catch (e) {
      /* ignore */
    }
    try {
      window.removeEventListener('scroll', onInvalidate, true);
    } catch (e) {
      /* ignore */
    }
    try {
      document.removeEventListener('fullscreenchange', onInvalidate, true);
    } catch (e) {
      /* ignore */
    }
  }

  var api = {
    init: function (settingsGetter) {
      if (typeof settingsGetter === 'function') getSettings = settingsGetter;
      if (started) return;
      started = true;
      bindGlobals();
      if (enabled) bindMove();
    },

    setEnabled: function (value) {
      var next = !!value;
      if (next === enabled) return;
      enabled = next;
      if (enabled) {
        bindMove();
      } else {
        unbindMove();
        cancelFrame();
        clearIdleTimer();
        unhide();
      }
    },

    isEnabled: function () {
      return enabled;
    },

    isHidden: function () {
      return hidden;
    },

    // Manual shortcut: hide right now, no hover requirement, regardless of
    // where the pointer is. Any real mouse move afterwards unhides.
    hideNow: function () {
      try {
        clearIdleTimer();
        hide();
      } catch (e) {
        /* never throw */
      }
    },

    // Full stop: leave the page exactly as we found it and re-arm init().
    teardown: function () {
      enabled = false;
      unbindMove();
      unbindGlobals();
      cancelFrame();
      clearIdleTimer();
      unhide();
      removeStyle();
      invalidateRect();
      lastX = null;
      lastY = null;
      started = false;
    }
  };

  VTX.cursorHide = api;
})();
