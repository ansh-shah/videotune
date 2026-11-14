(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  /* Re-injection into a page we already run in: keep the existing instance so
   * VTX.main.start() re-arms it. Replacing it would orphan the old observer,
   * timers and listeners with no way left to shut them down. */
  if (VTX.videoFinder) return;

  const MIN_AREA = 200 * 100;
  const CACHE_MS = 500;
  const DEBOUNCE_MS = 300;
  const POLL_MS = 1500;

  let cached = null;
  let cachedAt = 0;
  let lastVideo = null;
  let lastScanCount = 0;
  let listeners = [];
  let started = false;
  let debounceTimer = 0;
  let observer = null;
  let pollTimer = 0;

  function visibleArea(rect, vw, vh) {
    const left = Math.max(rect.left, 0);
    const top = Math.max(rect.top, 0);
    const right = Math.min(rect.right, vw);
    const bottom = Math.min(rect.bottom, vh);
    const w = right - left;
    const h = bottom - top;
    if (w <= 0 || h <= 0) return 0;
    return w * h;
  }

  function isPlaying(v) {
    try {
      return !v.paused && !v.ended && v.readyState >= 2;
    } catch (e) {
      return false;
    }
  }

  function compute() {
    let best = null;
    let bestArea = 0;
    let bestPlaying = false;
    let videos;
    try {
      videos = document.querySelectorAll('video');
    } catch (e) {
      lastScanCount = 0;
      return null;
    }
    lastScanCount = videos.length;
    /* Viewport size is loop-invariant; reading it per video forces a layout
     * read for every candidate. */
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    for (let i = 0; i < videos.length; i++) {
      const v = videos[i];
      if (!v || !v.isConnected) continue;
      let rect;
      try {
        rect = v.getBoundingClientRect();
      } catch (e) {
        continue;
      }
      if (rect.width * rect.height <= MIN_AREA) continue;
      const area = visibleArea(rect, vw, vh);
      if (area <= 0) continue;
      const playing = isPlaying(v);
      if (best === null || area > bestArea + 1) {
        best = v;
        bestArea = area;
        bestPlaying = playing;
      } else if (Math.abs(area - bestArea) <= 1 && playing && !bestPlaying) {
        best = v;
        bestArea = area;
        bestPlaying = playing;
      }
    }
    return best;
  }

  function getActiveVideo() {
    const now = Date.now();
    if (cachedAt && now - cachedAt < CACHE_MS) {
      if (cached === null || cached.isConnected) return cached;
    }
    cached = compute();
    /* Sticky: during SPA navigations and player rebuilds the video can briefly
     * measure 0×0 or drop out of the scan for a beat. Reporting null then makes
     * downstream consumers tear down transforms and visibly re-align, so keep
     * the last known video for as long as it is still attached. A genuinely
     * removed video fails isConnected and null propagates as before. */
    if (!cached && lastVideo && lastVideo.isConnected) cached = lastVideo;
    cachedAt = now;
    return cached;
  }

  function invalidate() {
    cachedAt = 0;
    cached = null;
  }

  /* Poll only once this frame is known to hold a video element, and only while
   * the tab is visible. A video can appear only through a DOM mutation, so the
   * observer alone covers the empty case and video-less frames cost nothing. */
  function shouldPoll() {
    if (!started) return false;
    try {
      if (document.hidden) return false;
    } catch (e) {
      /* treat an unreadable visibility state as visible */
    }
    return lastScanCount > 0 || lastVideo !== null;
  }

  function syncPolling() {
    const want = shouldPoll();
    if (want && !pollTimer) {
      pollTimer = setInterval(check, POLL_MS);
    } else if (!want && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = 0;
    }
  }

  function check() {
    /* The CACHE_MS cache already keeps repeated callers cheap; force a fresh
     * scan only when nothing has computed one for a whole poll interval. */
    const now = Date.now();
    if (!cachedAt || now - cachedAt >= POLL_MS) invalidate();
    let v = null;
    try {
      v = getActiveVideo();
    } catch (e) {
      v = null;
    }
    if (v === lastVideo) {
      syncPolling();
      return;
    }
    lastVideo = v;
    syncPolling();
    for (let i = 0; i < listeners.length; i++) {
      try {
        listeners[i](v);
      } catch (e) {
        /* never throw from listeners */
      }
    }
  }

  function scheduleCheck() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function () {
      debounceTimer = 0;
      try {
        if (document.hidden) return;
      } catch (e) {
        /* treat an unreadable visibility state as visible */
      }
      check();
    }, DEBOUNCE_MS);
  }

  function onFullscreenChange() {
    invalidate();
    check();
  }

  function onVisibilityChange() {
    let hidden = false;
    try {
      hidden = !!document.hidden;
    } catch (e) {
      hidden = false;
    }
    if (hidden) {
      /* Stop polling; the observer stays connected and its callback bails. */
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = 0;
      }
      return;
    }
    invalidate();
    check();
  }

  function onVideoChange(cb) {
    if (typeof cb !== 'function') return;
    listeners.push(cb);
  }

  function init() {
    if (started) return;
    started = true;
    try {
      observer = new MutationObserver(scheduleCheck);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {
      /* documentElement may be unavailable in exotic frames */
      observer = null;
    }
    try {
      document.addEventListener('fullscreenchange', onFullscreenChange, true);
      document.addEventListener('visibilitychange', onVisibilityChange, true);
    } catch (e) {
      /* ignore */
    }
    check();
  }

  function teardown() {
    started = false;
    if (observer) {
      try {
        observer.disconnect();
      } catch (e) {
        /* ignore */
      }
      observer = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = 0;
    }
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = 0;
    }
    try {
      document.removeEventListener('fullscreenchange', onFullscreenChange, true);
      document.removeEventListener('visibilitychange', onVisibilityChange, true);
    } catch (e) {
      /* ignore */
    }
    /* `listeners` is deliberately kept. Subscriptions are page-lifetime: each
     * subscriber binds once and never re-subscribes, so clearing the array
     * here would permanently lose video-change events after a restart. Nothing
     * can emit while torn down anyway (observer, timers and events are all
     * gone) and every callback is guarded by its own started/enabled flag. */
    cached = null;
    cachedAt = 0;
    lastVideo = null;
    lastScanCount = 0;
  }

  VTX.videoFinder = {
    getActiveVideo: getActiveVideo,
    onVideoChange: onVideoChange,
    init: init,
    teardown: teardown
  };
})();
