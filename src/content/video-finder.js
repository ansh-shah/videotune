(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});
  // Re-injection reuses the instance and its subscriptions.
  if (VTX.videoFinder) return;

  const MIN_AREA = 200 * 100;
  const SETTLE_MS = 150;
  const PLAYBACK_EVENTS = ['playing', 'pause', 'ended', 'loadeddata'];
  const listeners = new Set();
  const styledElements = new Set();

  let videos = new Set();
  let cached = null;
  let lastVideo = null;
  let started = false;
  let needsDiscovery = true;
  let needsMeasure = true;
  let checkTimer = 0;
  let mutations = null;
  let playerStyles = null;
  let resizes = null;
  let intersections = null;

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

  function compute() {
    let best = null;
    let bestArea = 0;
    let bestPlaying = false;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    for (const video of videos) {
      if (!video.isConnected) continue;
      const rect = video.getBoundingClientRect();
      if (rect.width * rect.height <= MIN_AREA) continue;
      const area = visibleArea(rect, vw, vh);
      if (area <= 0) continue;
      const playing = !video.paused && !video.ended && video.readyState >= 2;
      if (!best || area > bestArea + 1 || (Math.abs(area - bestArea) <= 1 && playing && !bestPlaying)) {
        best = video;
        bestArea = area;
        bestPlaying = playing;
      }
    }
    // A connected player can briefly measure 0 × 0 during a fullscreen or SPA transition.
    return best || (lastVideo && lastVideo.isConnected ? lastVideo : null);
  }

  function stopWatchingStyles() {
    playerStyles.disconnect();
    styledElements.clear();
    document.removeEventListener('transitionend', onAnimationEnd, true);
    document.removeEventListener('animationend', onAnimationEnd, true);
  }

  function watchStyles(next) {
    stopWatchingStyles();
    // A CSS transform can bring a small player above MIN_AREA or change the
    // largest of several players without firing ResizeObserver.
    if (!next.size || (next.size === 1 && next.has(cached))) return;
    document.addEventListener('transitionend', onAnimationEnd, true);
    document.addEventListener('animationend', onAnimationEnd, true);
    for (const video of next) {
      for (let el = video; el && !styledElements.has(el); el = el.parentElement) {
        styledElements.add(el);
        playerStyles.observe(el, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
      }
    }
  }

  function discover() {
    needsDiscovery = false;
    const next = new Set(document.querySelectorAll('video'));
    for (const video of videos) {
      if (!next.has(video)) {
        resizes.unobserve(video);
        intersections.unobserve(video);
      }
    }
    for (const video of next) {
      if (!videos.has(video)) {
        resizes.observe(video);
        intersections.observe(video);
      }
    }
    watchStyles(next);

    if (next.size > 1 && videos.size <= 1) {
      window.addEventListener('scroll', scheduleMeasure, { capture: true, passive: true });
      for (const type of PLAYBACK_EVENTS) document.addEventListener(type, onMediaChange, true);
    } else if (next.size <= 1 && videos.size > 1) {
      stopComparingVideos();
    }
    videos = next;
  }

  function getActiveVideo() {
    if (!started) return null;
    if (document.hidden) return cached && cached.isConnected ? cached : null;
    if (needsDiscovery) discover();
    if (needsMeasure || (cached && !cached.isConnected)) {
      cached = compute();
      needsMeasure = false;
      if (videos.size === 1 && cached && styledElements.size) stopWatchingStyles();
    }
    return cached;
  }

  function check() {
    if (!started || document.hidden) return;
    const video = getActiveVideo();
    if (video === lastVideo) return;
    lastVideo = video;
    for (const cb of listeners) {
      try { cb(video); } catch (e) { /* keep notifying the other subscribers */ }
    }
  }

  function scheduleMeasure() {
    if (!started || document.hidden || (!videos.size && !needsDiscovery)) return;
    needsMeasure = true;
    if (checkTimer) return;
    checkTimer = setTimeout(function () {
      checkTimer = 0;
      check();
    }, SETTLE_MS);
  }

  function containsVideo(nodes) {
    for (const node of nodes) {
      if (node.localName === 'video' || (node.firstElementChild && node.querySelector('video'))) return true;
    }
    return false;
  }

  function onMutations(records) {
    if (!started || document.hidden || needsDiscovery) return;
    for (const record of records) {
      if (containsVideo(record.addedNodes) || containsVideo(record.removedNodes)) {
        needsDiscovery = true;
        scheduleMeasure();
        return;
      }
    }
  }

  function onMediaChange(event) {
    if (videos.has(event.target)) scheduleMeasure();
  }

  function onAnimationEnd(event) {
    if (styledElements.has(event.target)) scheduleMeasure();
  }

  function onFullscreenChange() {
    needsMeasure = true;
    check();
  }

  function stopComparingVideos() {
    window.removeEventListener('scroll', scheduleMeasure, true);
    for (const type of PLAYBACK_EVENTS) document.removeEventListener(type, onMediaChange, true);
  }

  function stopObserving() {
    mutations.disconnect();
    stopWatchingStyles();
    resizes.disconnect();
    intersections.disconnect();
    stopComparingVideos();
    clearTimeout(checkTimer);
    checkTimer = 0;
    videos.clear();
    needsDiscovery = true;
    needsMeasure = true;
  }

  function onVisibilityChange() {
    if (document.hidden) {
      stopObserving();
    } else {
      mutations.observe(document, { childList: true, subtree: true });
      check();
    }
  }

  function onVideoChange(cb) {
    if (typeof cb === 'function') listeners.add(cb);
    return function () { listeners.delete(cb); };
  }

  function init() {
    if (started) return;
    started = true;
    mutations = new MutationObserver(onMutations);
    playerStyles = new MutationObserver(scheduleMeasure);
    resizes = new ResizeObserver(scheduleMeasure);
    intersections = new IntersectionObserver(scheduleMeasure, { threshold: [0, 0.25, 0.5, 0.75, 1] });

    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('fullscreenchange', onFullscreenChange, true);
    window.addEventListener('resize', scheduleMeasure);
    onVisibilityChange();
  }

  function teardown() {
    if (!started) return;
    started = false;
    stopObserving();
    document.removeEventListener('visibilitychange', onVisibilityChange);
    document.removeEventListener('fullscreenchange', onFullscreenChange, true);
    window.removeEventListener('resize', scheduleMeasure);
    cached = null;
    lastVideo = null;
    // Subscribers that stay bound across an extension restart receive the next selection.
  }

  VTX.videoFinder = {
    getActiveVideo: getActiveVideo,
    onVideoChange: onVideoChange,
    init: init,
    teardown: teardown
  };
})();
