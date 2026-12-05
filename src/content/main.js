(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  /* Re-injection (the site was re-enabled): re-arm through the closure that
   * owns the one-time listeners instead of registering a second set. */
  if (globalThis.__VTX_INIT__ && VTX.main && typeof VTX.main.start === 'function') {
    try {
      VTX.main.start();
    } catch (e) {
      /* ignore */
    }
    return;
  }
  globalThis.__VTX_INIT__ = true;

  let eff = null;
  let running = false;

  function fmt(n) {
    const v = Math.round(n);
    return v < 0 ? '−' + Math.abs(v) : String(v);
  }

  function activeState() {
    try {
      const v = VTX.videoFinder.getActiveVideo();
      if (!v) return null;
      return VTX.transform.getState(v);
    } catch (e) {
      return null;
    }
  }

  /* The speed notes stay up 35% longer than the rest. */
  const SPEED_NOTE_MS = Math.round(700 * 1.35);

  function hud(text, ms) {
    try {
      if (VTX.hud) VTX.hud.show(text, ms);
    } catch (e) {
      /* ignore */
    }
  }

  function rateLabel(rate) {
    return Math.round(rate * 100) / 100 + '×';
  }

  function speedText(rate) {
    return rate === 1 ? 'Normal speed' : rateLabel(rate) + ' speed';
  }

  function stepSpeed(dir) {
    if (!VTX.speedLock) return;
    const result = VTX.speedLock.step(dir);
    if (!result) return;
    if (result.locked) hud(rateLabel(result.rate) + ' speed locked');
    else hud(speedText(result.rate));
  }

  function zoomHud() {
    const s = activeState();
    if (s) hud('Zoom ' + Math.round(s.scale * 100) + '%');
  }

  function axisHud(axis) {
    const s = activeState();
    if (s) hud((axis === 'x' ? 'Across ' : 'Down ') + fmt(axis === 'x' ? s.x : s.y) + ' px');
  }

  const actions = {
    moveUp: function () {
      VTX.transform.moveUp();
      axisHud('y');
    },
    moveDown: function () {
      VTX.transform.moveDown();
      axisHud('y');
    },
    moveLeft: function () {
      VTX.transform.moveLeft();
      axisHud('x');
    },
    moveRight: function () {
      VTX.transform.moveRight();
      axisHud('x');
    },
    zoomIn: function () {
      VTX.transform.zoomIn();
      zoomHud();
    },
    zoomOut: function () {
      VTX.transform.zoomOut();
      zoomHud();
    },
    reset: function () {
      VTX.transform.reset();
      hud('Framing reset');
    },
    toggleAutoAlign: function () {
      Promise.resolve()
        .then(function () {
          return VTX.autoAlign.toggle();
        })
        .then(function (on) {
          hud('Auto-align ' + (on ? 'on' : 'off'));
        })
        .catch(function () {
          /* ignore */
        });
    },
    hideCursorNow: function () {
      try {
        VTX.cursorHide.hideNow();
      } catch (e) {
        /* ignore */
      }
    },
    toggleSpeedLock: function (info) {
      if (!VTX.speedLock) return;
      const result = VTX.speedLock.toggle(info);
      if (!result) return;
      if (result.locked) hud(rateLabel(result.rate) + ' speed locked', SPEED_NOTE_MS);
      else hud(speedText(result.rate), SPEED_NOTE_MS);
    },
    speedUp: function () {
      stepSpeed(1);
    },
    speedDown: function () {
      stepSpeed(-1);
    }
  };

  function refresh() {
    /* A settings change must never re-enable features on a torn-down page. */
    if (!running) return Promise.resolve();
    return VTX.settings
      .effective(location.hostname)
      .then(function (next) {
        if (!running) return;
        eff = next;
        try {
          VTX.autoAlign.setEnabled(eff.autoAlign);
        } catch (e) {
          /* auto-align unavailable */
        }
        try {
          VTX.cursorHide.setEnabled(eff.cursorHide);
        } catch (e) {
          /* cursor-hide unavailable */
        }
      })
      .catch(function () {
        /* ignore */
      });
  }

  function getEff() {
    return eff;
  }

  function tearDown(mod) {
    try {
      if (mod && typeof mod.teardown === 'function') mod.teardown();
    } catch (e) {
      /* module has no teardown, or it threw */
    }
  }

  function start() {
    if (running) return;
    running = true;
    try {
      VTX.transform.init(getEff);
    } catch (e) {
      /* ignore */
    }
    try {
      VTX.autoAlign.init(getEff);
    } catch (e) {
      /* ignore */
    }
    try {
      VTX.cursorHide.init(getEff);
    } catch (e) {
      /* ignore */
    }
    try {
      if (VTX.speedLock) VTX.speedLock.init(getEff);
    } catch (e) {
      /* ignore */
    }
    try {
      VTX.keybinds.init(getEff, actions);
    } catch (e) {
      /* ignore */
    }
    if (VTX.youtubeLimits) VTX.youtubeLimits.init();
    /* Last: init() ends in a scan that emits the current video to everything
     * subscribed above, so the subscribers have to be started by then. */
    try {
      VTX.videoFinder.init();
    } catch (e) {
      /* ignore */
    }
    try {
      refresh();
    } catch (e) {
      /* ignore */
    }
  }

  function stop() {
    if (!running) return;
    running = false;
    eff = null;
    try {
      VTX.autoAlign.setEnabled(false);
    } catch (e) {
      /* ignore */
    }
    try {
      VTX.cursorHide.setEnabled(false);
    } catch (e) {
      /* ignore */
    }
    tearDown(VTX.youtubeLimits);
    tearDown(VTX.transform);
    tearDown(VTX.videoFinder);
    tearDown(VTX.keybinds);
    tearDown(VTX.speedLock);
    tearDown(VTX.hud);
    tearDown(VTX.cursorHide);
    tearDown(VTX.autoAlign);
  }

  /** What the popup's framing pad needs to draw the current picture. */
  function frameInfo() {
    if (!running) return null;
    const v = VTX.videoFinder.getActiveVideo();
    if (!v) return null;
    const s = VTX.transform.getState(v);
    const box = v.parentElement ? v.parentElement.getBoundingClientRect() : null;
    const width = v.offsetWidth;
    const height = v.offsetHeight;
    if (!width || !height) return null;
    return {
      scale: s.scale, x: s.x, y: s.y, baseY: s.baseY,
      width: width, height: height,
      stageWidth: box && box.width ? Math.max(box.width, width) : width,
      stageHeight: box && box.height ? Math.max(box.height, height) : height,
      area: width * height
    };
  }

  function onFrameMessage(msg, respond) {
    try {
      if (msg.reset) VTX.transform.reset();
      else if (msg.view) VTX.transform.setView(msg.view);
      respond(frameInfo());
    } catch (e) {
      respond(null);
    }
  }

  /* Registered once, outside start/stop, so they survive a teardown. */
  try {
    chrome.runtime.onMessage.addListener(function (msg, sender, respond) {
      if (msg && msg.type === 'VTX_TEARDOWN' &&
          VTX.sites && VTX.sites.matchesUrl(msg.pattern, location.href)) stop();
      if (msg && msg.type === 'VTX_CONTENT_STATUS') respond({ running: running });
      if (msg && msg.type === 'VTX_FRAME' && running) onFrameMessage(msg, respond);
    });
  } catch (e) {
    /* ignore */
  }

  try {
    VTX.settings.onChange(refresh, location.hostname);
  } catch (e) {
    /* ignore */
  }

  VTX.main = { start: start, stop: stop, frameInfo: frameInfo };

  start();
})();
