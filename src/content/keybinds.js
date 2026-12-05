(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  /* Re-injection: keep the existing instance (see video-finder.js). */
  if (VTX.keybinds) return;

  const C = VTX.constants;

  let getSettings = null;
  let actions = null;
  let started = false;

  /* A "hold" shortcut fires only while Space, or the main mouse button on the
   * video, is held down: the same gestures YouTube uses for its temporary 2×.
   * The video's speed and play state are noted when the hold starts, before
   * the page reacts to it, so actions can see the speed from before the hold
   * and the play state can be put back after it. */
  const hold = { active: false, kind: null, video: null, rate: 1, paused: true, used: false };
  let lastRelease = 0;
  let clickTimer = 0;

  function isEditable(target) {
    if (!target) return false;
    try {
      if (target.isContentEditable) return true;
      const tag = target.tagName ? String(target.tagName).toLowerCase() : '';
      return tag === 'input' || tag === 'textarea' || tag === 'select';
    } catch (e) {
      return false;
    }
  }

  function keybinds() {
    let s = null;
    try {
      s = typeof getSettings === 'function' ? getSettings() : null;
    } catch (e) {
      s = null;
    }
    if (s && s.keybinds) return s.keybinds;
    return C.DEFAULT_KEYBINDS;
  }

  function activeVideo() {
    try {
      return VTX.videoFinder.getActiveVideo() || null;
    } catch (e) {
      return null;
    }
  }

  function matches(combo, e) {
    return (
      !!combo &&
      combo.code === e.code &&
      !!combo.alt === e.altKey &&
      !!combo.shift === e.shiftKey &&
      !!combo.ctrl === e.ctrlKey &&
      !!combo.meta === e.metaKey
    );
  }

  // ------------------------------------------------------------------ holds --

  function beginHold(kind, video) {
    hold.active = true;
    hold.kind = kind;
    hold.video = video;
    hold.used = false;
    hold.rate = video && video.playbackRate > 0 ? video.playbackRate : 1;
    hold.paused = video ? !!video.paused : true;
  }

  function restorePaused(video, paused) {
    try {
      if (!video || !video.isConnected || !!video.paused === paused) return;
      if (paused) video.pause();
      else {
        const played = video.play();
        if (played && typeof played.catch === 'function') played.catch(function () {});
      }
    } catch (e) {
      /* ignore */
    }
  }

  function swallowClick(e) {
    stopSwallowingClick();
    try {
      e.preventDefault();
      e.stopImmediatePropagation();
    } catch (err) {
      /* ignore */
    }
  }

  function stopSwallowingClick() {
    if (clickTimer) clearTimeout(clickTimer);
    clickTimer = 0;
    try {
      window.removeEventListener('click', swallowClick, true);
    } catch (e) {
      /* ignore */
    }
  }

  function endHold() {
    if (!hold.active) return;
    const used = hold.used;
    const kind = hold.kind;
    const video = hold.video;
    const paused = hold.paused;
    hold.active = false;
    hold.kind = null;
    hold.video = null;
    hold.used = false;
    lastRelease = Date.now();
    if (!used || !video) return;
    /* The page still sees the release: YouTube needs it to end its own hold
     * cleanly. A short press would also count as a play/pause toggle, so a
     * mouse hold drops the click that follows, and either kind puts the play
     * state back once the page has handled the release. */
    if (kind === 'pointer') {
      stopSwallowingClick();
      try {
        window.addEventListener('click', swallowClick, true);
        clickTimer = setTimeout(stopSwallowingClick, 400);
      } catch (e) {
        /* ignore */
      }
    }
    setTimeout(function () {
      restorePaused(video, paused);
    }, 0);
    setTimeout(function () {
      restorePaused(video, paused);
    }, 150);
  }

  function onPointerDown(e) {
    try {
      if (!e || e.button !== 0 || hold.active || isEditable(e.target)) return;
      const video = activeVideo();
      if (!video || typeof video.getBoundingClientRect !== 'function') return;
      const r = video.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
      beginHold('pointer', video);
    } catch (err) {
      /* never throw from listeners */
    }
  }

  function onPointerUp() {
    if (hold.kind === 'pointer') endHold();
  }

  function onKeyUp(e) {
    if (e && e.code === 'Space' && hold.kind === 'space') endHold();
  }

  function onBlur() {
    endHold();
  }

  // --------------------------------------------------------------- shortcuts --

  function run(action, arg) {
    const fn = actions ? actions[action] : null;
    if (typeof fn !== 'function') return false;
    try {
      fn(arg);
    } catch (err) {
      /* never throw from listeners */
    }
    return true;
  }

  function onKeyDown(e) {
    try {
      if (!e) return;
      if (
        e.code === 'Space' && !e.repeat && !hold.active &&
        !e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && !isEditable(e.target)
      ) {
        beginHold('space', activeVideo());
      }
      if (e.defaultPrevented) return;
      if (isEditable(e.target)) return;
      const binds = keybinds();
      /* Hold shortcuts win while a hold is on, so Space + B can share B with a
       * plain shortcut. They are inert the rest of the time. */
      const passes = hold.active ? [true, false] : [false];
      for (const holdPass of passes) {
        for (const action in binds) {
          const combo = binds[action];
          if (!combo || !!combo.hold !== holdPass || !matches(combo, e)) continue;
          e.preventDefault();
          e.stopImmediatePropagation();
          if (holdPass) hold.used = true;
          run(action, {
            repeat: !!e.repeat,
            hold: holdPass ? { kind: hold.kind, video: hold.video, rate: hold.rate, paused: hold.paused } : null
          });
          return;
        }
      }
    } catch (err) {
      /* never throw from listeners */
    }
  }

  const LISTENERS = [
    ['keydown', onKeyDown],
    ['keyup', onKeyUp],
    ['pointerdown', onPointerDown],
    ['pointerup', onPointerUp],
    ['pointercancel', onPointerUp],
    ['blur', onBlur]
  ];

  function init(settingsGetter, actionMap) {
    if (typeof settingsGetter === 'function') getSettings = settingsGetter;
    if (actionMap) actions = actionMap;
    if (started) return;
    started = true;
    for (const [type, fn] of LISTENERS) {
      try {
        window.addEventListener(type, fn, true);
      } catch (e) {
        /* ignore */
      }
    }
  }

  function teardown() {
    started = false;
    for (const [type, fn] of LISTENERS) {
      try {
        window.removeEventListener(type, fn, true);
      } catch (e) {
        /* ignore */
      }
    }
    stopSwallowingClick();
    hold.active = false;
    hold.kind = null;
    hold.video = null;
    hold.used = false;
  }

  VTX.keybinds = {
    init: init,
    teardown: teardown,
    isHolding: function () { return hold.active; },
    lastRelease: function () { return lastRelease; }
  };
})();
