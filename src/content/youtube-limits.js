(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});
  if (VTX.youtubeLimits || window.top !== window || !VTX.youtubePrefs.isYouTubeHost(location.hostname)) return;

  const CHECKPOINT_MS = 60000;
  const off = { dailyMinutes: 0, blockShorts: false };
  let prefs = off;
  let unsubscribePrefs = null;
  let navigationEvents = null;
  let playerEvents = null;
  let trackDaily = false;
  let unsubscribeVideo = null;
  let prefVersion = 0;
  let route = '';
  let suspended = false;
  let waiting = new WeakSet();
  let playingVideo = null;
  let segment = null;
  let pending = [];
  let ledger = null;
  let requestedDay = null;
  let timer = null;
  let notice = null;
  let dailyDismissed = false;
  let address = '';

  function watchRoute() {
    if (/^\/shorts(?:\/|$)/.test(location.pathname)) return 'shorts';
    if (location.pathname === '/watch' || /^\/live\/[^/]/.test(location.pathname)) return 'watch';
    return '';
  }

  function dayAt(time) {
    const date = new Date(time);
    const dayStartMs = date.setHours(0, 0, 0, 0);
    const nextResetMs = date.setDate(date.getDate() + 1);
    return { dayStartMs, nextResetMs, usedMs: 0, intervals: [] };
  }

  function accept(record) {
    if (!record || !Number.isFinite(record.usedMs) || !Array.isArray(record.intervals)) return;
    if (record.dayStartMs !== dayAt(Date.now()).dayStartMs) return;
    // A storage change can arrive before the reply to an earlier checkpoint.
    if (!ledger || ledger.dayStartMs !== record.dayStartMs || record.usedMs >= ledger.usedMs) ledger = record;
  }

  function requestUsage(range) {
    const message = { type: 'VTX_YT_USAGE' };
    const snapshotDay = requestedDay;
    if (range) {
      range.sending = true;
      message.startMs = range.startMs;
      message.endMs = range.endMs;
    }
    try {
      chrome.runtime.sendMessage(message, function (reply) {
        if (range) range.sending = false;
        if (chrome.runtime.lastError || !reply || !reply.ok) {
          if (!range && requestedDay === snapshotDay) requestedDay = null;
          return;
        }
        if (range) pending = pending.filter(function (r) { return r !== range; });
        accept(reply);
        update();
      });
    } catch (e) {
      if (range) range.sending = false;
      else requestedDay = null;
    }
  }

  function readDay(now) {
    const today = dayAt(now);
    if (!ledger || ledger.dayStartMs !== today.dayStartMs) ledger = today;
    if (requestedDay !== today.dayStartMs) {
      requestedDay = today.dayStartMs;
      requestUsage();
    }
  }

  function elapsed(now) {
    const wall = Math.max(0, now - segment.startMs);
    const monotonic = Math.max(0, performance.now() - segment.mono);
    // Wall time can jump when a laptop wakes. For a missed checkpoint, use
    // the playhead to keep a suspended player from spending hours of budget.
    if (!segment.video.isConnected || wall > CHECKPOINT_MS + 5000 || Math.abs(wall - monotonic) > 5000) {
      const played = (segment.video.currentTime - segment.position) * 1000 / segment.rate;
      return Math.round(Math.min(wall, monotonic, CHECKPOINT_MS, Math.max(0, played) || 0));
    }
    return wall;
  }

  function finishSegment(now) {
    if (!segment) return;
    const startMs = segment.startMs;
    const endMs = startMs + elapsed(now);
    segment = null;
    if (endMs > startMs) pending.push({ startMs, endMs, sending: false });
    // Semantically duplicate reports are safe. A failed send gets another
    // chance at the next transition without a retry timer on a paused tab.
    pending.forEach(function (range) { if (!range.sending) requestUsage(range); });
  }

  function unreported(start, end) {
    start = Math.max(start, ledger.compactedThroughMs || ledger.dayStartMs);
    end = Math.min(end, ledger.nextResetMs);
    if (end <= start) return 0;
    let total = end - start;
    for (let i = ledger.intervals.length - 1; i >= 0; i--) {
      const [left, right] = ledger.intervals[i];
      if (right <= start) break;
      total -= Math.max(0, Math.min(right, end) - Math.max(left, start));
    }
    return total;
  }

  function remaining(now) {
    let used = ledger.usedMs;
    for (const range of pending) used += unreported(range.startMs, range.endMs);
    if (segment) used += unreported(segment.startMs, segment.startMs + elapsed(now));
    return prefs.dailyMinutes * 60000 - used;
  }

  function removeNotice() {
    if (!notice) return;
    notice.placement.disconnect();
    notice.dialog.close();
    notice.host.remove();
    notice = null;
  }

  function showNotice(reason) {
    if (!notice) {
      const host = document.createElement('div');
      const shadow = host.attachShadow({ mode: 'closed' });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`
        dialog { box-sizing:border-box; width:min(360px, calc(100vw - 32px)); margin:auto; padding:28px;
          border:1px solid #454854; border-radius:16px; background:#202127; color:#f7f7fa;
          box-shadow:0 12px 48px #0007; font:15px/1.5 system-ui,sans-serif; text-align:left; }
        dialog::backdrop { background:rgba(15,16,21,.78); }
        h2 { margin:0; font:600 22px/1.25 system-ui,sans-serif; }
        p { margin:10px 0 22px; color:#d1d1da; }
        a { display:inline-block; color:#171722; background:#dedcff; padding:8px 14px; border-radius:8px;
          text-decoration:none; font-weight:600; }
        button { margin:6px 0 0 6px; padding:8px 4px; font:inherit; color:#eeeef5; background:transparent;
          border:0; text-decoration:underline; cursor:pointer; }
        :is(a, button):focus-visible { outline:2px solid white; outline-offset:3px; }
      `);
      shadow.adoptedStyleSheets = [sheet];
      const dialog = document.createElement('dialog');
      const title = document.createElement('h2');
      const detail = document.createElement('p');
      const link = document.createElement('a');
      const stay = document.createElement('button');
      title.id = 'title';
      detail.id = 'detail';
      dialog.setAttribute('aria-labelledby', title.id);
      dialog.setAttribute('aria-describedby', detail.id);
      function dismissDaily() {
        if (notice && notice.reason === 'daily') {
          dailyDismissed = true;
          removeNotice();
        }
      }
      dialog.addEventListener('cancel', function (e) { e.preventDefault(); dismissDaily(); });
      link.href = '/feed/subscriptions';
      link.textContent = 'Go to subscriptions';
      stay.type = 'button';
      stay.textContent = 'Stay on this page';
      stay.addEventListener('click', dismissDaily);
      dialog.append(title, detail, link, stay);
      shadow.append(dialog);
      document.documentElement.append(host);
      // YouTube can replace page elements during navigation. Only watch the
      // host's immediate parent, and only for the lifetime of the notice.
      const placement = new MutationObserver(function () {
        if (notice && !host.isConnected) syncRoute();
      });
      placement.observe(document.documentElement, { childList: true });
      notice = { host, dialog, title, detail, stay, placement, reason: null };
    }
    if (notice.reason !== reason) {
      notice.reason = reason;
      notice.title.textContent = reason === 'shorts' ? 'Shorts are blocked' : 'Daily watch limit reached';
      notice.detail.textContent = reason === 'shorts' ? 'You can turn Shorts back on in VideoTune options.' : 'Your watch time resets at midnight.';
      notice.stay.hidden = reason === 'shorts';
    }
    if (!notice.dialog.open) notice.dialog.showModal();
  }

  function update() {
    clearTimeout(timer);
    timer = null;
    const now = Date.now();
    if (!route || suspended || !playerEvents) {
      finishSegment(now);
      removeNotice();
      return;
    }

    const shortsBlocked = route === 'shorts' && prefs.blockShorts;
    if (prefs.dailyMinutes && !shortsBlocked) readDay(now);
    // Framing ignores very small players. Their playback still uses watch time.
    if (playingVideo && !playingVideo.isConnected) playingVideo = null;
    const video = VTX.videoFinder.getActiveVideo() || playingVideo;
    const canCount = !shortsBlocked && prefs.dailyMinutes && !document.hidden && video && video.isConnected &&
      !video.paused && !video.ended && !video.seeking && video.readyState >= 3 && !waiting.has(video);
    if (segment && (!canCount || segment.video !== video)) finishSegment(now);
    const left = prefs.dailyMinutes && !shortsBlocked ? remaining(now) : Infinity;
    if (shortsBlocked || left <= 0) {
      finishSegment(now);
      if (!notice || !notice.host.isConnected) {
        removeNotice();
        for (const player of document.querySelectorAll('video')) if (!player.paused) player.pause();
      } else if (video && !video.paused) {
        video.pause();
      }
      if (shortsBlocked || !dailyDismissed) showNotice(shortsBlocked ? 'shorts' : 'daily');
      if (!shortsBlocked && !document.hidden) timer = setTimeout(update, ledger.nextResetMs - now);
      return;
    }

    dailyDismissed = false;
    removeNotice();
    if (!canCount) return;
    if (!segment) segment = { video, startMs: now, mono: performance.now(), position: video.currentTime, rate: video.playbackRate };
    const delay = Math.max(1, Math.min(CHECKPOINT_MS - (now - segment.startMs), left, ledger.nextResetMs - now));
    timer = setTimeout(function () {
      finishSegment(Date.now());
      update();
    }, Math.ceil(delay));
  }

  function onMedia(e) {
    const video = e.target;
    if (video.tagName !== 'VIDEO') return;
    if (e.type === 'play' || e.type === 'playing') {
      dailyDismissed = false;
      playingVideo = video;
    }
    if (e.type === 'playing' || e.type === 'seeked') waiting.delete(video);
    if (['play', 'waiting', 'seeking', 'emptied', 'loadstart', 'error'].includes(e.type)) waiting.add(video);
    if (e.type === 'ratechange' && segment && segment.video === video) finishSegment(Date.now());
    if (route !== watchRoute()) syncRoute();
    else update();
    if (notice && (e.type === 'play' || e.type === 'playing') && !video.paused) video.pause();
  }

  function onUsageChange(changes) {
    if (!changes.youtubeUsage || !prefs.dailyMinutes) return;
    accept(changes.youtubeUsage.newValue);
    update();
  }

  function onFullscreen() {
    // Restack the native dialog above a player that just entered fullscreen.
    if (notice) notice.dialog.close();
    update();
  }

  function syncRoute() {
    const nextAddress = location.pathname + location.search;
    if (address !== nextAddress) dailyDismissed = false;
    address = nextAddress;
    const next = watchRoute();
    route = prefs.dailyMinutes || (prefs.blockShorts && next === 'shorts') ? next : '';
    const wantsDaily = Boolean(route && prefs.dailyMinutes && !(route === 'shorts' && prefs.blockShorts));
    if (playerEvents && (!route || wantsDaily !== trackDaily)) {
      playerEvents.abort();
      playerEvents = null;
      if (trackDaily) chrome.storage.local.onChanged.removeListener(onUsageChange);
      unsubscribeVideo();
      unsubscribeVideo = null;
      playingVideo = null;
      waiting = new WeakSet();
      requestedDay = null;
    }
    if (route && !playerEvents) {
      trackDaily = wantsDaily;
      playerEvents = new AbortController();
      const options = { capture: true, signal: playerEvents.signal };
      const types = ['play', 'playing'];
      if (trackDaily) {
        if (!VTX.videoFinder.getActiveVideo()) {
          playingVideo = Array.from(document.querySelectorAll('video')).find(video => !video.paused) || null;
        }
        types.push('pause', 'waiting', 'ended', 'seeking', 'seeked', 'emptied', 'loadstart', 'error', 'ratechange');
        document.addEventListener('visibilitychange', update, options);
        chrome.storage.local.onChanged.addListener(onUsageChange);
      }
      for (const type of types) document.addEventListener(type, onMedia, options);
      document.addEventListener('fullscreenchange', onFullscreen, options);
      unsubscribeVideo = VTX.videoFinder.onVideoChange(update);
    }
    update();
  }

  function applyPrefs(next) {
    prefs = next;
    if (!prefs.dailyMinutes) requestedDay = null;
    if (prefs.dailyMinutes || prefs.blockShorts) {
      if (!navigationEvents) {
        navigationEvents = new AbortController();
        const options = { signal: navigationEvents.signal };
        document.addEventListener('yt-navigate-finish', syncRoute, options);
        window.addEventListener('popstate', syncRoute, options);
        if (window.navigation) window.navigation.addEventListener('currententrychange', syncRoute, options);
        window.addEventListener('pagehide', function () { suspended = true; update(); }, options);
        window.addEventListener('pageshow', function () { suspended = false; syncRoute(); }, options);
        suspended = false;
      }
    } else if (navigationEvents) {
      navigationEvents.abort();
      navigationEvents = null;
    }
    syncRoute();
  }

  function init() {
    if (unsubscribePrefs) return;
    const version = ++prefVersion;
    unsubscribePrefs = VTX.youtubePrefs.onChange(function (next) {
      prefVersion++;
      applyPrefs(next);
    });
    VTX.youtubePrefs.read().then(function (next) {
      if (prefVersion === version) applyPrefs(next);
    }).catch(function () {});
  }

  function teardown() {
    prefVersion++;
    if (unsubscribePrefs) unsubscribePrefs();
    unsubscribePrefs = null;
    applyPrefs(off);
  }

  VTX.youtubeLimits = { init, teardown };
})();
