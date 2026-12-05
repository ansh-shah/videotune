/* Playback speed: the speed lock and the faster / slower steps.
 *
 * YouTube's own hold-for-2× puts a "2×" badge over the top of the player and
 * lasts only as long as the hold. VideoTune sets the video element's speed
 * directly instead, so YouTube shows no badge, and holds it at that "target"
 * speed until you change it with VideoTune again or pick a speed in the
 * player's own menu. With "Keep the speed for the next video" on, the target
 * also carries over when the tab moves to another video.
 */
(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  /* Re-injection: keep the existing instance (see video-finder.js). */
  if (VTX.speedLock) return;

  const C = VTX.constants;

  /* When a hold ends, YouTube puts its own speed back. Speed changes during a
   * hold and for this long after one, or after VideoTune sets a speed, are
   * undone; later ones hand the speed back to the page. */
  const SETTLE_MS = 1500;
  /* A new video can take a while to start, and YouTube applies its own speed
   * somewhere along the way. Undo speed changes until it plays, or this long. */
  const LOAD_SETTLE_MS = 5000;
  const MIN_RATE = 0.1;
  const MAX_RATE = 16;

  let getSettings = null;
  let started = false;
  let videoChangeBound = false;

  let target = null; // the speed VideoTune is holding, or null when the page's own speed applies
  let lock = null; // while locked: { base, after }. base: speed to unlock to. after: VideoTune speed to resume, or null
  /* Stepping while locked changes the locked speed for this tab. It lasts
   * until the Locked speed setting itself changes. */
  let lockOverride = null; // { rate, setting }
  let video = null; // the element being held at target
  let original = 1; // the element's speed before VideoTune took over, put back on teardown
  let originalDefault = 1;
  let guardUntil = 0;
  let loadingUntil = 0;

  function now() {
    return Date.now();
  }

  function round(rate) {
    return Math.round(rate * 100) / 100;
  }

  function validRate(rate) {
    const n = Number(rate);
    return isFinite(n) && n >= MIN_RATE && n <= MAX_RATE ? round(n) : null;
  }

  function options() {
    let s = null;
    try {
      s = typeof getSettings === 'function' ? getSettings() : null;
    } catch (e) {
      s = null;
    }
    const d = C.DEFAULT_GLOBAL;
    const step = s ? Number(s.speedStep) : NaN;
    return {
      lockRate: validRate(s && s.lockRate) || d.lockRate,
      speedStep: isFinite(step) && step > 0 && step <= 4 ? step : d.speedStep,
      carryOver: s && typeof s.speedCarryOver === 'boolean' ? s.speedCarryOver : d.speedCarryOver
    };
  }

  function lockRate() {
    const setting = options().lockRate;
    if (lockOverride && lockOverride.setting === setting) return lockOverride.rate;
    lockOverride = null;
    return setting;
  }

  function activeVideo() {
    try {
      return VTX.videoFinder.getActiveVideo() || null;
    } catch (e) {
      return null;
    }
  }

  function settling() {
    const t = now();
    if (t < guardUntil || t < loadingUntil) return true;
    const kb = VTX.keybinds;
    try {
      if (kb && kb.isHolding()) return true;
      if (kb && t < kb.lastRelease() + SETTLE_MS) return true;
    } catch (e) {
      /* keybinds unavailable */
    }
    return false;
  }

  function setRate(el, rate) {
    try {
      el.playbackRate = rate;
    } catch (e) {
      /* ignore */
    }
  }

  function apply() {
    if (!video || target === null) return;
    setRate(video, target);
    /* A new source starts at defaultPlaybackRate, so the next video begins
     * at the target before the page applies its own speed. */
    if (options().carryOver) {
      try {
        video.defaultPlaybackRate = target;
      } catch (e) {
        /* ignore */
      }
    }
  }

  function onRateChange() {
    if (target === null || !video || video.playbackRate === target) return;
    if (settling()) setRate(video, target);
    else stop(null); // someone chose another speed: keep theirs
  }

  function onLoadStart() {
    if (target === null) return;
    if (!options().carryOver) {
      stop(null); // the new source already reset the speed
      return;
    }
    loadingUntil = now() + LOAD_SETTLE_MS;
    apply();
  }

  function onPlaying() {
    if (!loadingUntil) return;
    loadingUntil = 0;
    guardUntil = now() + SETTLE_MS;
    apply();
  }

  function attach(el) {
    if (video === el) return;
    detach();
    video = el;
    try {
      el.addEventListener('ratechange', onRateChange);
      el.addEventListener('loadstart', onLoadStart);
      el.addEventListener('playing', onPlaying);
    } catch (e) {
      /* ignore */
    }
  }

  function detach() {
    const el = video;
    if (!el) return;
    video = null;
    try {
      el.removeEventListener('ratechange', onRateChange);
      el.removeEventListener('loadstart', onLoadStart);
      el.removeEventListener('playing', onPlaying);
      if (el.defaultPlaybackRate !== originalDefault) el.defaultPlaybackRate = originalDefault;
    } catch (e) {
      /* ignore */
    }
  }

  /** Hold `el` at `rate`. `from` is the speed it had before VideoTune. */
  function hold(el, rate, from) {
    if (target === null || video !== el) {
      original = from > 0 ? from : 1;
      originalDefault = el.defaultPlaybackRate > 0 ? el.defaultPlaybackRate : 1;
    }
    attach(el);
    target = rate;
    guardUntil = now() + SETTLE_MS;
    loadingUntil = 0;
    apply();
  }

  /** Stop holding the speed; optionally set `restoreTo` on the way out. */
  function stop(restoreTo) {
    const el = video;
    target = null;
    lock = null;
    loadingUntil = 0;
    detach();
    if (el && restoreTo !== null && restoreTo !== undefined && el.isConnected) setRate(el, restoreTo);
  }

  /**
   * The lock shortcut. `info.hold` is the speed and play state noted when
   * Space or the mouse went down, before YouTube's own 2× could kick in.
   * Returns { locked, rate } for the note, or null when nothing changed.
   */
  function toggle(info) {
    if (!started || (info && info.repeat)) return null;
    const el = activeVideo();
    if (lock) {
      const current = lock;
      lock = null;
      const holder = el || video;
      if (current.after !== null && holder) {
        hold(holder, current.after, original);
        return { locked: false, rate: current.after };
      }
      stop(current.base);
      return { locked: false, rate: current.base };
    }
    if (!el) return null;
    const rate = lockRate();
    const held = info && info.hold && info.hold.video === el ? info.hold : null;
    const before = held ? held.rate : el.playbackRate;
    const after = target !== null && video === el ? target : null;
    let base = after !== null ? after : before > 0 ? before : 1;
    if (base === rate && rate !== 1) base = 1;
    const keepOriginal = after !== null ? original : null;
    lock = { base: base, after: after !== null && after !== rate ? after : null };
    hold(el, rate, before > 0 ? before : 1);
    if (keepOriginal !== null) original = keepOriginal;
    return { locked: true, rate: rate };
  }

  /**
   * The faster / slower shortcuts: dir is 1 or -1. While locked, a step
   * changes the locked speed and the lock stays on, so the lock shortcut
   * still goes back to the speed from before the lock.
   * Returns { rate, locked } or null.
   */
  function step(dir) {
    if (!started) return null;
    const el = activeVideo();
    if (!el) return null;
    const holding = target !== null && video === el;
    const from = holding ? target : el.playbackRate > 0 ? el.playbackRate : 1;
    const next = Math.min(MAX_RATE, Math.max(MIN_RATE, round(from + dir * options().speedStep)));
    if (lock && holding) {
      lockOverride = { rate: next, setting: options().lockRate };
      hold(el, next, original);
      return { rate: next, locked: true };
    }
    const keepOriginal = holding ? original : null;
    hold(el, next, from);
    if (keepOriginal !== null) original = keepOriginal;
    return { rate: next, locked: false };
  }

  function isLocked() {
    return !!lock;
  }

  function getTarget() {
    return target;
  }

  function init(settingsGetter) {
    if (typeof settingsGetter === 'function') getSettings = settingsGetter;
    if (started) return;
    started = true;
    if (videoChangeBound) return;
    try {
      VTX.videoFinder.onVideoChange(function (el) {
        /* Bound once for the life of the page; must stay inert while torn down.
         * The finder can blink to null; that is not a new player. */
        if (!started || target === null || !el || el === video) return;
        if (!options().carryOver) {
          stop(lock ? lock.base : original);
          return;
        }
        const keep = target;
        const keepOriginal = original;
        detach();
        hold(el, keep, el.playbackRate > 0 ? el.playbackRate : 1);
        original = keepOriginal;
        loadingUntil = now() + LOAD_SETTLE_MS;
      });
      videoChangeBound = true;
    } catch (e) {
      /* ignore */
    }
  }

  function teardown() {
    if (target !== null) stop(original);
    lockOverride = null;
    started = false;
  }

  VTX.speedLock = {
    toggle: toggle,
    step: step,
    isLocked: isLocked,
    getTarget: getTarget,
    init: init,
    teardown: teardown
  };
})();
