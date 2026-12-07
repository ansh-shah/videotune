/* VideoTune — auto align-to-top.
 * Removes letterboxing ABOVE the picture content by pushing the video up
 * via VTX.transform's baseY channel. Vertical only; never touches x.
 * Classic script, isolated world, loaded after video-finder.js + transform.js.
 */
(function () {
  'use strict';

  var VTX = (globalThis.VTX = globalThis.VTX || {});

  /* Re-injection: keep the existing instance (see video-finder.js). */
  if (VTX.autoAlign) return;

  /* ---------------------------------------------------------------- tuning */

  var MAX_SETTLE_FRAMES = 4;    // stop even if the player overrides our transform
  var SAMPLE_MS = 4000;         // baked-bar sampler cadence while playing
  var SAMPLE_MAX_MS = 24000;    // sampler cadence ceiling once the minimum holds
  var SAMPLE_STABLE_MAX = 4;    // holds before the cadence is stretched again
  var FS_SETTLE_MS = 120;       // fullscreen relayout is async; correct again after
  var SW = 96, SH = 54;         // sampler canvas size
  var LUMA_MAX = 22;            // pixel is "black" at or below this luma
  var BLACK_ROW_RATIO = 0.92;   // fraction of black pixels that makes a row black
  var MAX_BAR_FRACTION = 0.4;   // above this the sample is a dark scene, not a bar
  var MIN_BAR_RATIO = 0.02;     // below this, treat the bar as absent
  var MIN_SAMPLES = 3;          // usable samples needed before the bar push applies
  var MIN_SAMPLE_SPAN_MS = 6000;// ...and they must span this much playback time
  var FS_COVER_RATIO = 0.5;     // video covering this much viewport reads as fullscreen
  var DAMPING = 1;              // measurement is exact, so full-step correction
  var CONVERGED_PX = 1;         // deadzone: |delta| < 1px means "done"
  var TAINT_CACHE_MAX = 64;     // bound the tainted-src bookkeeping
  var AR_16_9 = 16 / 9;
  var AR_SLACK = 0.12;          // >12% off 16:9 (Shorts, ultrawide) → use reported AR
  var FS_RECT_RATIO = 0.92;     // video covering this much of the display uses cached 16:9 math
  var SCREEN_FIT_PX = 2;        // viewport within this of the display size fills the screen
  var NOTCH_SLACK_PX = 4;       // inset left over after this much reads as already cleared

  /* ----------------------------------------------------------------- state */

  var inited = false;
  var enabled = false;

  var sampleTimer = 0;
  var fsTimer = 0;
  var frameId = 0;
  var fullscreenRoot = null;

  var trackedVideo = null;      // video we currently have media listeners on
  var videoListeners = [];      // [type, handler] pairs bound to trackedVideo
  var videoRO = null;           // Watches the video and the player that lays it out

  var fitVideo = null;          // video the cached objectFit belongs to
  var fitValue = null;          // cached getComputedStyle(v).objectFit

  var userChangeBound = false;
  var videoChangeBound = false;
  var unsubscribeDisplay = null;

  /* Baked-bar sampler state. Rolling minimum is per video source: dark scenes
   * over-report the bar, so the minimum over time converges on the truth. */
  var canvas = null;
  var ctx = null;
  var ctxUnavailable = false;
  var sampleSrc = '';           // currentSrc the rolling min belongs to
  var sampleMinRows = -1;       // -1 = no usable sample yet
  var sampleStable = 0;         // consecutive samples that did not lower the min
  var sampleIntervalMs = SAMPLE_MS;
  var lastSampleAt = 0;         // last sample *attempt* — drives the cadence
  var usableCount = 0;          // usable samples taken for sampleSrc
  var firstUsableAt = 0;        // first/last usable sample timestamps — one dark
  var lastUsableAt = 0;         // scene must not pass for a baked-in bar
  var taintedSrcs = Object.create(null);
  var taintedStreams = new WeakSet();
  var taintedCount = 0;

  /* --------------------------------------------------------------- helpers */

  function safe(fn) {
    return function () {
      try { return fn.apply(null, arguments); } catch (e) { /* never throw from a listener */ }
    };
  }

  function clamp(n, lo, hi) {
    return n < lo ? lo : (n > hi ? hi : n);
  }

  function activeVideo() {
    try {
      var f = VTX.videoFinder;
      var v = f && typeof f.getActiveVideo === 'function' ? f.getActiveVideo() : null;
      return v && v.isConnected ? v : null;
    } catch (e) {
      return null;
    }
  }

  function srcOf(v) {
    try { return v.currentSrc || v.src || ''; } catch (e) { return ''; }
  }

  function isYouTubeHost() {
    try {
      var h = location.hostname || '';
      return h === 'youtu.be' || /(^|\.)youtube\.com$/.test(h) || /(^|\.)youtube-nocookie\.com$/.test(h);
    } catch (e) {
      return false;
    }
  }

  function isYouTubeShorts() {
    try {
      return /\/shorts\//.test(location.pathname || '');
    } catch (e) {
      return false;
    }
  }

  /* YouTube watch/embed is almost always 16:9. Shorts and cinematic uploads
   * still report a real frame size, so keep those on the measured AR. */
  function useYouTube16x9() {
    return isYouTubeHost() && !isYouTubeShorts();
  }

  function currentProfile() {
    try {
      return VTX.displays && typeof VTX.displays.current === 'function'
        ? VTX.displays.current()
        : null;
    } catch (e) {
      return null;
    }
  }

  function letterboxTopOf(width, height, ar) {
    try {
      if (VTX.displays && typeof VTX.displays.letterboxTop === 'function') {
        return VTX.displays.letterboxTop(width, height, ar);
      }
    } catch (e) { /* fall through */ }
    if (!width || !height || !ar || ar <= 0) return 0;
    if (width / height >= ar - 1e-6) return 0;
    var gap = (height - width / ar) / 2;
    return gap > 0 && isFinite(gap) ? gap : 0;
  }

  function nearFullDisplay(rect, profile) {
    var vw = 0;
    var vh = 0;
    try {
      vw = window.innerWidth || 0;
      vh = window.innerHeight || 0;
    } catch (e) { vw = 0; vh = 0; }
    if (!vw && profile) vw = profile.width || 0;
    if (!vh && profile) vh = profile.height || 0;
    if (!vw || !vh || !rect) return false;
    return rect.width >= vw * FS_RECT_RATIO && rect.height >= vh * FS_RECT_RATIO;
  }

  /* True when the viewport is the whole display. Some browsers keep full
   * screen below the camera notch, so the viewport can be shorter than the
   * display it was measured on, and the cached display math no longer fits. */
  function fillsScreen(profile) {
    if (!profile || !profile.width || !profile.height) return false;
    var vw = 0, vh = 0;
    try {
      vw = window.innerWidth || 0;
      vh = window.innerHeight || 0;
    } catch (e) { return false; }
    return Math.abs(vw - profile.width) <= SCREEN_FIT_PX &&
      Math.abs(vh - profile.height) <= SCREEN_FIT_PX;
  }

  /* The part of the cached notch inset that reaches into a full screen
   * viewport. Full screen fills the display from the bottom up, so a viewport
   * that is shorter than the display starts that many points down, and when
   * it already starts below the notch there is nothing left to clear. */
  function fullscreenTopInset(profile) {
    var inset = profile && profile.topInset > 0 ? profile.topInset : 0;
    if (!inset || !profile.height) return inset;
    var vh = 0;
    try { vh = window.innerHeight || 0; } catch (e) { vh = 0; }
    if (!vh) return inset;
    var above = profile.height - vh;
    var left = inset - (above > 0 ? above : 0);
    return left > NOTCH_SLACK_PX ? left : 0;
  }

  function stateOf(v) {
    try {
      var s = VTX.transform && typeof VTX.transform.getState === 'function'
        ? VTX.transform.getState(v) : null;
      if (!s) return null;
      return {
        scale: isFinite(s.scale) && s.scale > 0 ? s.scale : 1,
        x: isFinite(s.x) ? s.x : 0,
        y: isFinite(s.y) ? s.y : 0,
        baseY: isFinite(s.baseY) ? s.baseY : 0
      };
    } catch (e) {
      return null;
    }
  }

  function setBaseY(v, px) {
    try {
      if (VTX.transform && typeof VTX.transform.setBaseY === 'function') {
        VTX.transform.setBaseY(v, px);
      }
    } catch (e) { /* ignore */ }
  }

  function invalidateFit() {
    fitVideo = null;
    fitValue = null;
  }

  /* At most one recompute per displayed frame, whatever fired. */
  function scheduleRecompute() {
    if (!enabled || document.hidden || !trackedVideo || frameId) return;
    var remaining = MAX_SETTLE_FRAMES;
    function settle() {
      frameId = 0;
      if (recompute() && --remaining > 0) frameId = requestAnimationFrame(settle);
    }
    frameId = requestAnimationFrame(settle);
  }

  function cancelScheduled() {
    if (frameId) {
      try { cancelAnimationFrame(frameId); } catch (e) { /* ignore */ }
      frameId = 0;
    }
  }

  /* --------------------------------------------------- baked-bar sampler */

  function isTainted(v) {
    var src = srcOf(v);
    return src ? taintedSrcs[src] === true : taintedStreams.has(v.srcObject || v);
  }

  function markTainted(v) {
    var src = srcOf(v);
    if (!src) {
      taintedStreams.add(v.srcObject || v);
      return;
    }
    if (taintedCount >= TAINT_CACHE_MAX) {
      taintedSrcs = Object.create(null);
      taintedCount = 0;
    }
    taintedSrcs[src] = true;
    taintedCount++;
  }

  function ensureCtx() {
    if (ctx || ctxUnavailable) return ctx;
    try {
      canvas = document.createElement('canvas');
      canvas.width = SW;
      canvas.height = SH;
      ctx = canvas.getContext('2d', { willReadFrequently: true });
    } catch (e) {
      ctx = null;
    }
    if (!ctx) ctxUnavailable = true;
    return ctx;
  }

  function resetSampleFor(src) {
    sampleSrc = src || '';
    sampleMinRows = -1;
    sampleStable = 0;
    sampleIntervalMs = SAMPLE_MS;
    lastSampleAt = 0;
    usableCount = 0;
    firstUsableAt = 0;
    lastUsableAt = 0;
  }

  /* Keep the accumulated estimate while the source is unchanged. It is only
   * trustworthy because it accumulates across scenes, so resetting it on a
   * re-attach or an enable/disable toggle of the same video would throw away
   * hard-won confidence and let one dark frame pass for a bar again. */
  function syncSampleSrc(src) {
    if ((src || '') !== sampleSrc) resetSampleFor(src);
  }

  /* One frame is not evidence of a baked-in bar: a dark scene sampled once
   * would clip the top of the picture, then "un-clip" when a brighter frame
   * lowered the estimate. Require agreement across several samples spread over
   * real playback time before pushing. */
  function hasConfidence() {
    if (usableCount < MIN_SAMPLES) return false;
    return (lastUsableAt - firstUsableAt) >= MIN_SAMPLE_SPAN_MS;
  }

  /* Count consecutive black rows from the top of the decoded frame.
   * Returns -1 when the sample is unusable (tainted, not ready, dark scene). */
  function measureBarRows(v) {
    if (!v || !v.isConnected) return -1;
    if (v.seeking) return -1;
    if (!(v.readyState >= 2)) return -1;
    if (!v.videoWidth || !v.videoHeight) return -1;

    if (isTainted(v)) return -1;
    if (!ensureCtx()) return -1;

    var data;
    try {
      ctx.drawImage(v, 0, 0, SW, SH);
      data = ctx.getImageData(0, 0, SW, SH).data;
    } catch (e) {
      if (e && (e.name === 'SecurityError' || e.code === 18)) {
        markTainted(v);
        // A tainted canvas stays unreadable even after the source changes.
        ctx = null;
        canvas = null;
      }
      return -1;
    }
    if (!data) return -1;

    var needed = SW * BLACK_ROW_RATIO;
    var maxRows = SH * MAX_BAR_FRACTION;
    var rows = 0;

    for (var y = 0; y < SH; y++) {
      var dark = 0;
      var base = y * SW * 4;
      for (var x = 0; x < SW; x++) {
        var i = base + x * 4;
        var luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        if (luma <= LUMA_MAX) dark++;
      }
      if (dark >= needed) rows++;
      else break;
    }

    if (rows > maxRows) return -1; // dark scene, not a letterbox bar
    return rows;
  }

  function sampleNow() {
    var v = trackedVideo;
    if (!enabled || document.hidden || !v || !v.isConnected || v.seeking ||
        v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;

    var src = srcOf(v);
    syncSampleSrc(src);

    var now = Date.now();
    lastSampleAt = now;

    var rows = measureBarRows(v);
    if (rows < 0) return; // unusable — keep whatever minimum we already have

    var wasConfident = hasConfidence();
    if (!usableCount) firstUsableAt = now;
    usableCount++;
    lastUsableAt = now;

    var lowered = sampleMinRows < 0 || rows < sampleMinRows;
    if (lowered) sampleMinRows = rows;

    if (lowered || (!wasConfident && hasConfidence())) {
      sampleStable = 0;
      sampleIntervalMs = SAMPLE_MS;
      scheduleRecompute();
      return;
    }

    if (!hasConfidence()) {
      // Backoff must never starve the confidence gate: until the sample count
      // and time span are met, keep the base cadence so confidence can be
      // reached at all.
      sampleStable = 0;
      sampleIntervalMs = SAMPLE_MS;
      return;
    }

    // Confident and the rolling minimum held: readback is expensive, so sample
    // less often.
    sampleStable++;
    if (sampleStable >= SAMPLE_STABLE_MAX && sampleIntervalMs < SAMPLE_MAX_MS) {
      sampleStable = 0;
      sampleIntervalMs = Math.min(sampleIntervalMs * 2, SAMPLE_MAX_MS);
    }
  }

  function barRatioFor(v) {
    var src = srcOf(v);
    if (src !== sampleSrc || sampleMinRows < 0) return 0;
    if (!hasConfidence()) return 0;
    var ratio = sampleMinRows / SH;
    if (!isFinite(ratio) || ratio < MIN_BAR_RATIO) return 0;
    return clamp(ratio, 0, MAX_BAR_FRACTION);
  }

  /* --------------------------------------------------- correction loop */

  function objectFitOf(v) {
    if (v !== fitVideo || fitValue === null) {
      var fit = 'contain';
      try { fit = getComputedStyle(v).objectFit || 'contain'; } catch (e) { /* keep default */ }
      fitVideo = v;
      fitValue = fit;
    }
    return fitValue;
  }

  function pictureAR(v) {
    var reported = 0;
    try {
      if (v.videoWidth && v.videoHeight) reported = v.videoWidth / v.videoHeight;
    } catch (e) {
      reported = 0;
    }
    if (useYouTube16x9()) {
      if (isFinite(reported) && reported > 0) {
        var rel = Math.abs(reported - AR_16_9) / AR_16_9;
        if (rel > AR_SLACK) return reported;
      }
      return AR_16_9;
    }
    return isFinite(reported) && reported > 0 ? reported : 0;
  }

  function isApprox16x9(ar) {
    return isFinite(ar) && Math.abs(ar - AR_16_9) / AR_16_9 <= AR_SLACK;
  }

  function letterboxGap(v, rect, profile, st) {
    // Top gap introduced by object-fit letterboxing, in on-screen px.
    var youtube = useYouTube16x9();
    var fit = objectFitOf(v);
    if (!youtube && fit !== 'contain' && fit !== 'scale-down') return 0; // cover / fill / none: no top gap

    var videoAR = pictureAR(v);
    if (!isFinite(videoAR) || videoAR <= 0) return 0;
    if (rect.height <= 0 || rect.width <= 0) return 0;

    if (
      youtube &&
      st &&
      st.scale === 1 &&
      profile &&
      fillsScreen(profile) &&
      nearFullDisplay(rect, profile) &&
      isApprox16x9(videoAR) &&
      typeof profile.letterboxTop16x9 === 'number'
    ) {
      return profile.letterboxTop16x9 > 0 ? profile.letterboxTop16x9 : 0;
    }

    var w = rect.width;
    var h = rect.height;
    if (youtube && fillsScreen(profile) && nearFullDisplay(rect, profile) && isApprox16x9(videoAR)) {
      if (profile.width) w = profile.width;
      if (profile.height) h = profile.height;
    }

    return letterboxTopOf(w, h, videoAR);
  }

  /* Untransformed top of the element's layout box, derived from the live rect
   * and the transform we ourselves applied: translate(x, y+baseY) scale(s)
   * around a 50% 50% origin. */
  function layoutTop(rect, st) {
    var ty = st.y + st.baseY;
    var s = st.scale;
    if (!isFinite(s) || s <= 0) return rect.top - ty;
    return rect.top - ty + (rect.height - rect.height / s) / 2;
  }

  function recompute() {
    if (!enabled || document.hidden) return;

    var v = trackedVideo;
    if (!v || !v.isConnected) return;
    if (!v.videoWidth || !v.videoHeight) {
      if (!useYouTube16x9()) return; // metadata not in yet; YouTube can assume 16:9
    }

    var rect;
    try { rect = v.getBoundingClientRect(); } catch (e) { return; }
    if (!rect || rect.width <= 0 || rect.height <= 0) return;

    var st = stateOf(v);
    if (!st) return;

    var profile = currentProfile();
    var fitGap = letterboxGap(v, rect, profile, st);
    var frameH = rect.height - 2 * fitGap;
    if (frameH < 0) frameH = 0;
    var barPx = barRatioFor(v) * frameH;

    var contentTop = rect.top + fitGap + barPx;

    var refTop;
    var fsEl = null;
    try { fsEl = document.fullscreenElement; } catch (e) { fsEl = null; }
    var fsVideo = false;
    if (fsEl) {
      if (fsEl === v || fsEl.contains(v)) {
        fsVideo = true;
      } else {
        /* SPA navigations can rebuild the player outside the element that
         * originally went fullscreen. While fullscreen is active, a video
         * covering most of the viewport is the fullscreen video. This only
         * picks the reference edge for the alignment math — nothing is
         * enabled or disabled by fullscreen state. */
        var vw = 0, vph = 0;
        try {
          vw = window.innerWidth || 0;
          vph = window.innerHeight || 0;
        } catch (e2) { vw = 0; vph = 0; }
        if (vw > 0 && vph > 0 && rect.width * rect.height >= vw * vph * FS_COVER_RATIO) {
          fsVideo = true;
        }
      }
    }
    if (fsVideo) {
      /* Align to the cached safe top (notch / menu bar), not y = 0. availTop
       * collapses to 0 while fullscreen, which is why the inset is stored
       * per display from a windowed measurement. */
      refTop = fullscreenTopInset(profile);
    } else {
      refTop = layoutTop(rect, st);  // align to the element's own box top
    }

    // User pan (st.y) is an intentional offset from the aligned baseline —
    // fold it into the target so the loop doesn't fight manual moves.
    var delta = refTop + st.y - contentTop;
    if (!isFinite(delta)) return;
    if (Math.abs(delta) < CONVERGED_PX) return;

    var vh = 0;
    try { vh = window.innerHeight || document.documentElement.clientHeight || 0; } catch (e) { vh = 0; }
    if (!vh) vh = 1080;

    var next = clamp(st.baseY + DAMPING * delta, -vh, vh);
    if (Math.abs(next - st.baseY) < 0.01) return;

    setBaseY(v, next);
    return true;
  }

  /* --------------------------------------------------- video bookkeeping */

  function ensureVideoRO() {
    if (videoRO || typeof ResizeObserver !== 'function') return videoRO;
    try {
      videoRO = new ResizeObserver(onResize);
    } catch (e) {
      videoRO = null;
    }
    return videoRO;
  }

  function detachVideoListeners() {
    stopSampling();
    cancelScheduled();
    if (trackedVideo) {
      for (var i = 0; i < videoListeners.length; i++) {
        try { trackedVideo.removeEventListener(videoListeners[i][0], videoListeners[i][1], true); } catch (e) { /* ignore */ }
      }
      if (videoRO) {
        videoRO.disconnect();
      }
    }
    videoListeners = [];
    trackedVideo = null;
    invalidateFit();
  }

  function attachVideoListeners(v) {
    if (!v || trackedVideo === v) return;

    videoListeners = [
      ['loadedmetadata', onResize],
      ['resize', onResize],
      ['seeked', refreshPlayer],
      ['loadeddata', refreshPlayer],
      ['playing', refreshPlayer]
    ];
    if (!isYouTubeHost()) {
      ['pause', 'ended', 'seeking', 'waiting', 'emptied', 'error'].forEach(function (event) {
        videoListeners.push([event, stopSampling]);
      });
    }

    trackedVideo = v;
    for (var i = 0; i < videoListeners.length; i++) {
      try { v.addEventListener(videoListeners[i][0], videoListeners[i][1], true); } catch (e) { /* ignore */ }
    }
    if (ensureVideoRO()) {
      videoRO.observe(v);
      if (v.parentElement) videoRO.observe(v.parentElement);
    }
  }

  function syncTrackedVideo() {
    var v = activeVideo();
    if (v === trackedVideo) return v;
    var prev = trackedVideo;
    detachVideoListeners();
    if (prev && prev.isConnected) setBaseY(prev, 0);
    if (v) {
      syncSampleSrc(srcOf(v));
      attachVideoListeners(v);
    }
    return v;
  }

  function stopSampling() {
    if (sampleTimer) clearTimeout(sampleTimer);
    sampleTimer = 0;
  }

  function scheduleSample() {
    var v = trackedVideo;
    if (!enabled || document.hidden || !v || !v.isConnected || v.paused || v.ended ||
        v.seeking || v.readyState < 3 || !v.videoWidth || !v.videoHeight ||
        ctxUnavailable || isTainted(v)) return;
    sampleTimer = setTimeout(function () {
      sampleTimer = 0;
      if (!v.paused && !v.ended && !v.seeking && v.readyState >= 3) sampleNow();
      scheduleSample();
    }, Math.max(0, lastSampleAt + sampleIntervalMs - Date.now()));
  }

  function refreshPlayer(event) {
    if (!enabled || document.hidden || !trackedVideo) return;
    if (!isYouTubeHost()) {
      stopSampling();
      syncSampleSrc(srcOf(trackedVideo));
      if ((event && event.type === 'seeked') || Date.now() - lastSampleAt >= sampleIntervalMs) sampleNow();
      scheduleSample();
    }
    scheduleRecompute();
  }

  function stopWork() {
    cancelScheduled();
    stopSampling();
    if (fsTimer) clearTimeout(fsTimer);
    fsTimer = 0;
  }

  /* ------------------------------------------------------------- API */

  function setEnabled(on) {
    on = !!on;
    if (on === enabled) return;
    enabled = on;
    syncFullscreenRoot();

    if (on) {
      if (VTX.displays && typeof VTX.displays.onChange === 'function') {
        unsubscribeDisplay = VTX.displays.onChange(scheduleRecompute);
      }
      invalidateFit();
      syncTrackedVideo();
      refreshPlayer();
    } else {
      if (unsubscribeDisplay) unsubscribeDisplay();
      unsubscribeDisplay = null;
      stopWork();
      var cur = activeVideo();
      var prev = trackedVideo;
      detachVideoListeners();
      if (cur) setBaseY(cur, 0);
      if (prev && prev !== cur && prev.isConnected) setBaseY(prev, 0);
      /* Sample state is intentionally kept: it is keyed to the src and stays
       * valid if the feature is toggled back on for the same video. Full
       * shutdown still clears it in teardown(). */
    }
  }

  function toggle() {
    var next = !enabled;
    setEnabled(next); // optimistic; main.js re-pushes on the storage change
    var p = null;
    try {
      if (VTX.settings && typeof VTX.settings.setDomain === 'function') {
        p = VTX.settings.setDomain(location.hostname, { autoAlign: next });
      }
    } catch (e) { p = null; }
    return Promise.resolve(p)
      .catch(function () { /* storage failure must not break the keybind */ })
      .then(function () { return next; });
  }

  var onResize = safe(function () {
    if (!enabled) return;
    invalidateFit();
    scheduleRecompute();
  });

  var onFsChange = safe(function () {
    syncFullscreenRoot();
    if (!enabled || document.hidden || !trackedVideo) return;
    onResize();
    // Fullscreen transitions relayout asynchronously; correct again after.
    if (fsTimer) clearTimeout(fsTimer);
    fsTimer = setTimeout(safe(function () {
      fsTimer = 0;
      onResize();
    }), FS_SETTLE_MS);
  });

  var onVisibility = safe(function () {
    if (!enabled) return;
    syncFullscreenRoot();
    if (document.hidden) {
      stopWork();
      return;
    }
    invalidateFit();
    syncTrackedVideo();
    refreshPlayer();
  });

  // A fullscreen player can finish a position transition without changing size.
  function onLayoutEnd(event) {
    if (trackedVideo && event.target.contains && event.target.contains(trackedVideo)) onResize();
  }

  function syncFullscreenRoot() {
    var root = enabled && !document.hidden ? document.fullscreenElement : null;
    if (root === fullscreenRoot) return;
    if (fullscreenRoot) {
      fullscreenRoot.removeEventListener('transitionend', onLayoutEnd, true);
      fullscreenRoot.removeEventListener('animationend', onLayoutEnd, true);
    }
    fullscreenRoot = root;
    if (root) {
      root.addEventListener('transitionend', onLayoutEnd, true);
      root.addEventListener('animationend', onLayoutEnd, true);
    }
  }

  function init() {
    if (inited) return;
    inited = true;

    try {
      window.addEventListener('resize', onResize, true);
      document.addEventListener('fullscreenchange', onFsChange, true);
      document.addEventListener('visibilitychange', onVisibility, true);
    } catch (e) { /* ignore */ }

    try {
      if (!userChangeBound && VTX.transform && typeof VTX.transform.onUserChange === 'function') {
        VTX.transform.onUserChange(scheduleRecompute);
        userChangeBound = true;
      }
    } catch (e) { /* ignore */ }

    try {
      if (!videoChangeBound && VTX.videoFinder && typeof VTX.videoFinder.onVideoChange === 'function') {
        VTX.videoFinder.onVideoChange(safe(function (v) {
          if (!enabled) return;
          syncTrackedVideo();
          if (v) refreshPlayer();
        }));
        videoChangeBound = true;
      }
    } catch (e) { /* ignore */ }

    try {
      if (VTX.displays && typeof VTX.displays.init === 'function') {
        VTX.displays.init({ content: true });
      }
    } catch (e) { /* ignore */ }
  }

  function teardown() {
    setEnabled(false);

    try { window.removeEventListener('resize', onResize, true); } catch (e) { /* ignore */ }
    try { document.removeEventListener('fullscreenchange', onFsChange, true); } catch (e) { /* ignore */ }
    try { document.removeEventListener('visibilitychange', onVisibility, true); } catch (e) { /* ignore */ }

    detachVideoListeners();
    if (videoRO) {
      try { videoRO.disconnect(); } catch (e) { /* ignore */ }
      videoRO = null;
    }
    resetSampleFor('');
    inited = false;
  }

  VTX.autoAlign = {
    init: init,
    setEnabled: setEnabled,
    recompute: safe(recompute),
    toggle: toggle,
    teardown: safe(teardown)
  };
})();
