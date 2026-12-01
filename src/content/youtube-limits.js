/* Counts YouTube watch time and enforces the limits the user chose. Runs only
 * in the top YouTube document, and only listens while a setting needs it. */
(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});
  if (VTX.youtubeLimits || window.top !== window || !VTX.limits.isYouTubeHost(location.hostname)) return;

  const L = VTX.limits;
  const UI = VTX.limitOverlay;
  const CHECKPOINT_MS = 60000;
  const ENDING_MS = 10 * L.MINUTE;

  let record = null;
  let settings = L.normalize(null);
  let recordVersion = 0;
  let unsubscribeSettings = null;
  let navigationEvents = null;
  let playerEvents = null;
  let unsubscribeVideo = null;
  let counting = false;
  let route = '';
  let address = '';
  let suspended = false;
  let waiting = new WeakSet();
  let playingVideo = null;
  let pausedVideo = null;
  let segment = null;
  let pending = [];
  let ledger = null;
  let ledgerLoaded = false;
  let requestedDay = null;
  let timer = null;
  let pillTimer = null;
  let cardReason = null;
  let dismissed = false;
  let finish = null;
  let warned = new Set();

  function watchRoute() {
    if (/^\/shorts(?:\/|$)/.test(location.pathname)) return 'shorts';
    if (location.pathname === '/watch' || /^\/live\/[^/]/.test(location.pathname)) return 'watch';
    // Anywhere else the main player can only be playing as the miniplayer.
    return 'mini';
  }

  function videoKey() {
    return location.pathname + '?' + new URLSearchParams(location.search || '').get('v');
  }

  // ----------------------------------------------------------------- ledger --

  function emptyDay(now) {
    const bounds = L.dayBounds(now);
    return {
      ...bounds, usedMs: 0, intervals: [], compactedThroughMs: bounds.dayStartMs,
      shorts: { usedMs: 0, intervals: [], compactedThroughMs: bounds.dayStartMs },
      recent: [], extensions: 0, bonusMs: 0, shortsBonusMs: 0, passUntil: 0, finishUsed: false, breakAckMs: 0
    };
  }

  function accept(day) {
    if (!day || !Number.isFinite(day.usedMs) || !Array.isArray(day.intervals)) return;
    if (day.dayStartMs !== L.dayBounds(Date.now()).dayStartMs) return;
    const next = { ...emptyDay(Date.now()), ...day };
    // A storage change can arrive before the reply to an earlier checkpoint.
    if (ledger && ledger.dayStartMs === next.dayStartMs &&
        (next.usedMs < ledger.usedMs || next.shorts.usedMs < ledger.shorts.usedMs ||
         next.extensions < ledger.extensions || next.breakAckMs < ledger.breakAckMs)) return;
    ledger = next;
    ledgerLoaded = true;
  }

  function send(message, done) {
    try {
      chrome.runtime.sendMessage(message, function (reply) {
        const failed = chrome.runtime.lastError || !reply || !reply.ok;
        done(failed ? null : reply);
      });
    } catch (e) {
      done(null);
    }
  }

  function requestUsage(range) {
    const message = { type: 'VTX_YT_USAGE' };
    const snapshotDay = requestedDay;
    if (range) {
      range.sending = true;
      message.startMs = range.startMs;
      message.endMs = range.endMs;
      if (range.shorts) message.shorts = true;
    }
    send(message, function (reply) {
      if (range) range.sending = false;
      if (!reply) {
        if (!range && requestedDay === snapshotDay) requestedDay = null;
        // Without a worker, fall back to what this tab has counted itself.
        if (!range && !ledgerLoaded) {
          ledgerLoaded = true;
          update();
        }
        return;
      }
      if (range) pending = pending.filter(function (r) { return r !== range; });
      accept(reply);
      update();
    });
  }

  function readDay(now) {
    const { dayStartMs } = L.dayBounds(now);
    if (!ledger || ledger.dayStartMs !== dayStartMs) {
      const previous = ledger;
      ledger = emptyDay(now);
      if (previous && previous.nextResetMs === dayStartMs) {
        ledger.passUntil = previous.passUntil;
        ledger.breakAckMs = previous.breakAckMs;
        ledger.recent = previous.intervals.slice(-200);
      } else {
        ledgerLoaded = false;
      }
      warned = new Set();
    }
    if (requestedDay !== dayStartMs) {
      requestedDay = dayStartMs;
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
    const shorts = segment.shorts;
    if (finish) finish.leftMs -= endMs - startMs;
    segment = null;
    if (endMs > startMs) pending.push({ startMs, endMs, shorts, sending: false });
    // Semantically duplicate reports are safe. A failed send gets another
    // chance at the next transition without a retry timer on a paused tab.
    pending.forEach(function (range) { if (!range.sending) requestUsage(range); });
  }

  /** Closed and open ranges this tab knows about that the ledger may not. */
  function localRanges(now) {
    const ranges = pending.map(function (r) { return { startMs: r.startMs, endMs: r.endMs, shorts: r.shorts }; });
    if (segment) ranges.push({ startMs: segment.startMs, endMs: segment.startMs + elapsed(now), shorts: segment.shorts });
    return ranges;
  }

  function unreported(union, start, end) {
    start = Math.max(start, union.compactedThroughMs || ledger.dayStartMs);
    end = Math.min(end, ledger.nextResetMs);
    if (end <= start) return 0;
    let total = end - start;
    for (let i = union.intervals.length - 1; i >= 0; i--) {
      const [left, right] = union.intervals[i];
      if (right <= start) break;
      total -= Math.max(0, Math.min(right, end) - Math.max(left, start));
    }
    return total;
  }

  /** The ledger as it would look if everything in this tab were reported. */
  function liveDay(now) {
    let usedMs = ledger.usedMs;
    let shortsMs = ledger.shorts.usedMs;
    for (const r of localRanges(now)) {
      usedMs += unreported(ledger, r.startMs, r.endMs);
      if (r.shorts) shortsMs += unreported(ledger.shorts, r.startMs, r.endMs);
    }
    return { ...ledger, usedMs, shorts: { usedMs: shortsMs } };
  }

  /** Watch time since the last five-minute gap or acknowledged reminder. */
  function streak(now) {
    const ranges = ledger.recent.concat(ledger.intervals).map(function (r) { return { startMs: r[0], endMs: r[1] }; })
      .concat(localRanges(now))
      .sort(function (a, b) { return b.startMs - a.startMs; });
    let edge = now;
    let total = 0;
    for (const r of ranges) {
      const end = Math.min(r.endMs, edge);
      if (edge - end >= L.BREAK_GAP_MS || end <= ledger.breakAckMs) break;
      const start = Math.max(r.startMs, ledger.breakAckMs);
      if (end > start) total += end - start;
      edge = Math.min(edge, r.startMs);
    }
    return total;
  }

  // ------------------------------------------------------------------ rules --

  function finishLeft(now) {
    return finish.leftMs - (segment ? elapsed(now) : 0);
  }

  function finishing(now) {
    if (finish && (finish.key !== videoKey() || finishLeft(now) <= 0)) finish = null;
    return Boolean(finish);
  }

  function blockReason(now, day, playing) {
    if (route === 'shorts' && settings.shorts === 'block') return 'shorts';
    if (finishing(now)) return null;
    // Until the first snapshot arrives, an extension may still be in force.
    if (!ledgerLoaded) return null;
    if (L.bedtime(settings, now).active && now >= day.passUntil) return 'bedtime';
    if (route === 'shorts' && L.shortsLeft(settings, day) <= 0) return 'shortsLimit';
    if (L.dailyLeft(settings, day) <= 0) return 'daily';
    if (settings.breakEvery && (playing || cardReason === 'break') &&
        streak(now) >= settings.breakEvery * L.MINUTE) return 'break';
    return null;
  }

  /** The next thing that will stop playback, and how soon. */
  function soonest(now, day) {
    const options = [{ kind: 'daily', ms: L.dailyLeft(settings, day) }];
    if (route === 'shorts') options.push({ kind: 'shorts', ms: L.shortsLeft(settings, day) });
    const bed = L.bedtime(settings, now);
    options.push({ kind: 'bedtime', ms: bed.active ? day.passUntil - now : bed.changesAt - now });
    return options.reduce(function (a, b) { return b.ms < a.ms ? b : a; });
  }

  function warnThresholds() {
    if (!settings.warnMinutes) return [];
    return (settings.warnMinutes > 1 ? [settings.warnMinutes, 1] : [1]).map(function (m) { return m * L.MINUTE; });
  }

  function warn(video, next, day) {
    const reached = warnThresholds().filter(function (ms) { return next.ms <= ms; });
    if (!reached.length || !ledgerLoaded || next.ms <= 0) return;
    const prefix = [next.kind, day.extensions, next.kind === 'daily' ? L.dayLimit(settings, day.dayStartMs) : ''].join(':');
    const nearest = prefix + ':' + reached[reached.length - 1];
    const fresh = !warned.has(nearest);
    for (const ms of reached) warned.add(prefix + ':' + ms);
    if (!fresh) return;
    const minutes = Math.max(1, Math.ceil(next.ms / L.MINUTE));
    const title = minutes + (minutes === 1 ? ' minute left' : ' minutes left');
    const detail = {
      daily: 'Then today\'s YouTube time is up.',
      shorts: 'Then Shorts stop for today.',
      bedtime: 'Then bedtime starts.'
    }[next.kind];
    UI.showToast(video, title, detail);
  }

  function leftLabel(ms) {
    if (ms <= L.MINUTE) return Math.max(0, Math.ceil(ms / 1000)) + ' s left';
    return L.duration(Math.ceil(ms / L.MINUTE)) + ' left';
  }

  function renderPill() {
    clearTimeout(pillTimer);
    pillTimer = null;
    const video = activeVideo();
    if (!playerEvents || !counting || route === 'mini' || suspended || document.hidden || UI.cardOpen || !video || settings.timer === 'off') {
      UI.hidePill();
      return;
    }
    const now = Date.now();
    if (finishing(now)) {
      UI.showPill(video, 'Finishing this video', true);
      return;
    }
    const left = soonest(now, liveDay(now)).ms;
    if (!Number.isFinite(left) || left <= 0 || (settings.timer === 'ending' && left > ENDING_MS)) {
      UI.hidePill();
      // The ten-minute mark needs a wake-up of its own.
      if (segment && Number.isFinite(left) && left > ENDING_MS) pillTimer = setTimeout(renderPill, left - ENDING_MS);
      return;
    }
    UI.showPill(video, leftLabel(left), left <= L.MINUTE);
    if (segment) {
      const step = left <= L.MINUTE ? 1000 : L.MINUTE;
      pillTimer = setTimeout(renderPill, (left % step || step) + 20);
    }
  }

  // ------------------------------------------------------------------- card --

  function closeCard() {
    cardReason = null;
    UI.closeCard();
  }

  function dismiss() {
    if (!cardReason || cardReason === 'shorts' || cardReason === 'shortsLimit') return;
    dismissed = true;
    closeCard();
    renderPill();
  }

  /* A storage event can clear pausedVideo before the reply arrives, so callers
   * capture the video when the button is pressed. */
  function resume(video) {
    update();
    if (video && video.isConnected && !cardReason) video.play();
  }

  function askFor(type) {
    const video = pausedVideo;
    send({ type, shorts: route === 'shorts' }, function (reply) {
      if (reply) accept(reply);
      if (reply) resume(video);
      else update();
    });
  }

  function extensionAction(day) {
    const left = L.extensionsLeft(settings, day);
    if (!left) return null;
    return {
      label: 'Watch ' + settings.extensionMinutes + ' more min (' + left + ' left)',
      wait: settings.extensionWait,
      run: function () { askFor('VTX_YT_EXTEND'); }
    };
  }

  function finishAction(video, day) {
    if (!settings.finishMinutes || day.finishUsed || !ledgerLoaded || !video || route !== 'watch') return null;
    const ms = (video.duration - video.currentTime) * 1000 / (video.playbackRate || 1);
    if (!(ms > 1000 && ms <= settings.finishMinutes * L.MINUTE)) return null;
    return {
      label: 'Finish this video (' + Math.ceil(ms / L.MINUTE) + ' min)',
      run: function () {
        const key = videoKey();
        const paused = pausedVideo;
        send({ type: 'VTX_YT_FINISH' }, function (reply) {
          if (reply) {
            accept(reply);
            // Counts playing time, so a pause does not use it up.
            finish = { key, leftMs: ms + 30000 };
            resume(paused);
          } else {
            update();
          }
        });
      }
    };
  }

  const SUBSCRIPTIONS = { label: 'Go to subscriptions', href: '/feed/subscriptions', primary: true };

  function cardFor(reason, now, day, video) {
    const noneAllowed = reason === 'daily' && L.dayLimit(settings, now) === 0;
    const extend = reason === 'shorts' || reason === 'break' || noneAllowed ? null : extensionAction(day);
    const ending = (reason === 'daily' && !noneAllowed) || reason === 'bedtime' ? finishAction(video, day) : null;
    const done = { label: 'I\'m done', primary: true, run: dismiss };
    const spec = {
      key: [reason, extend && extend.label, extend && extend.wait, ending && ending.label].join('|'),
      actions: [done, ending, extend].filter(Boolean),
      cancel: dismiss,
      detached: syncRoute
    };
    if (reason === 'shorts') {
      spec.title = 'Shorts are blocked';
      spec.detail = 'You can change this in VideoTune settings.';
      spec.actions = [SUBSCRIPTIONS];
    } else if (reason === 'shortsLimit') {
      spec.title = 'No more Shorts today';
      spec.detail = 'Regular videos still play. Shorts come back at midnight.';
      spec.used = day.shorts.usedMs;
      spec.limit = settings.shortsMinutes * L.MINUTE;
      spec.label = L.duration(spec.used / L.MINUTE) + ' of Shorts watched, limit ' + L.duration(settings.shortsMinutes);
      spec.actions = [SUBSCRIPTIONS, extend].filter(Boolean);
    } else if (reason === 'bedtime') {
      spec.title = 'Bedtime';
      spec.detail = 'YouTube videos are off until ' + L.clock(settings.bedEnd) + '.';
    } else if (reason === 'break') {
      spec.title = 'Time for a break';
      spec.detail = 'You have been watching for ' + L.duration(streak(now) / L.MINUTE) + '. Five minutes away starts the count again.';
      spec.actions = [
        { label: 'Take a break', primary: true, run: dismiss },
        { label: 'Keep watching', run: function () { askFor('VTX_YT_BREAK'); } }
      ];
    } else {
      const limit = L.dayLimit(settings, now);
      const weekday = new Date(now).toLocaleDateString([], { weekday: 'long' });
      spec.title = limit === 0 ? 'No YouTube today' : 'That\'s your YouTube time for today';
      spec.detail = limit === 0
        ? 'You set ' + weekday + ' to no watching. It resets at midnight.'
        : 'Your limit for ' + weekday + ' is ' + L.duration(limit) + '. It resets at midnight.';
      spec.used = day.usedMs;
      spec.limit = limit * L.MINUTE;
      spec.label = limit === 0 ? '' : L.duration(day.usedMs / L.MINUTE) + ' watched today' +
        (day.extensions ? ', with ' + day.extensions + (day.extensions === 1 ? ' extension' : ' extensions') : '');
    }
    return spec;
  }

  // ------------------------------------------------------------------- loop --

  function activeVideo() {
    // Feed previews can be larger than the miniplayer, so ask for it by name.
    if (route === 'mini') return document.querySelector('#movie_player video');
    // Framing ignores very small players. Their playback still uses watch time.
    if (playingVideo && !playingVideo.isConnected) playingVideo = null;
    return VTX.videoFinder.getActiveVideo() || playingVideo;
  }

  function update() {
    clearTimeout(timer);
    timer = null;
    const now = Date.now();
    if (record && record.next && !L.same(settings, L.resolve(record, now))) {
      applyRecord(record);
      return;
    }
    if (!route || suspended || !playerEvents) {
      finishSegment(now);
      closeCard();
      renderPill();
      return;
    }

    const shortsBlocked = route === 'shorts' && settings.shorts === 'block';
    if (!ledger) ledger = emptyDay(now);
    if (counting) readDay(now);
    const video = activeVideo();
    const playing = counting && !document.hidden && video && video.isConnected &&
      !video.paused && !video.ended && !video.seeking && video.readyState >= 3 && !waiting.has(video);
    if (segment && (!playing || segment.video !== video || segment.shorts !== (route === 'shorts'))) finishSegment(now);

    if (route === 'mini' && !playing && !cardReason) {
      UI.closeCard();
      renderPill();
      return;
    }

    let day = liveDay(now);
    const reason = blockReason(now, day, playing);
    if (reason) {
      finishSegment(now);
      const opening = !UI.cardOpen;
      if (opening) UI.closeCard();
      if (opening) {
        for (const player of document.querySelectorAll('video')) {
          if (player.paused) continue;
          if (!pausedVideo || player === video) pausedVideo = player;
          player.pause();
        }
      } else if (video && !video.paused) {
        pausedVideo = video;
        video.pause();
      }
      day = liveDay(now);
      if (shortsBlocked || !dismissed) {
        cardReason = reason;
        UI.showCard(cardFor(reason, now, day, video));
      }
      UI.removePlayer();
      renderPill();
      if (!document.hidden) {
        let wake = ledger.nextResetMs - now;
        if (reason === 'bedtime') wake = Math.min(wake, L.bedtime(settings, now).changesAt - now);
        if (reason === 'break') wake = Math.min(wake, L.BREAK_GAP_MS);
        timer = setTimeout(update, Math.max(1000, wake));
      }
      return;
    }

    dismissed = false;
    pausedVideo = null;
    closeCard();
    if (!playing) {
      renderPill();
      return;
    }
    if (!segment) {
      segment = { video, shorts: route === 'shorts', startMs: now, mono: performance.now(), position: video.currentTime, rate: video.playbackRate };
    }
    const wakes = [CHECKPOINT_MS - (now - segment.startMs), ledger.nextResetMs - now];
    if (finishing(now)) {
      wakes.push(finishLeft(now));
    } else {
      const next = soonest(now, day);
      warn(video, next, day);
      const bed = L.bedtime(settings, now);
      wakes.push(L.dailyLeft(settings, day), bed.active ? day.passUntil - now : bed.changesAt - now);
      if (route === 'shorts') wakes.push(L.shortsLeft(settings, day));
      if (settings.breakEvery) wakes.push(settings.breakEvery * L.MINUTE - streak(now));
      for (const ms of warnThresholds()) if (next.ms > ms) wakes.push(next.ms - ms);
    }
    renderPill();
    timer = setTimeout(function () {
      finishSegment(Date.now());
      update();
    }, Math.ceil(Math.max(1, Math.min(...wakes.filter(ms => ms > 0)))));
  }

  function onMedia(e) {
    const video = e.target;
    if (video.tagName !== 'VIDEO') return;
    if (e.type === 'play' || e.type === 'playing') {
      dismissed = false;
      playingVideo = video;
    }
    if (e.type === 'ended') finish = null;
    if (e.type === 'playing' || e.type === 'seeked') waiting.delete(video);
    if (['play', 'waiting', 'seeking', 'emptied', 'loadstart', 'error'].includes(e.type)) waiting.add(video);
    if (e.type === 'ratechange' && segment && segment.video === video) finishSegment(Date.now());
    if (route !== watchRoute()) syncRoute();
    else update();
    if (UI.cardOpen && (e.type === 'play' || e.type === 'playing') && !video.paused) {
      pausedVideo = video;
      video.pause();
    }
  }

  function onUsageChange(changes) {
    if (!changes.youtubeUsage || !counting) return;
    accept(changes.youtubeUsage.newValue);
    update();
  }

  function onFullscreen() {
    UI.restack();
    update();
  }

  function syncRoute() {
    const nextAddress = location.pathname + location.search;
    const next = watchRoute();
    if (address !== nextAddress) {
      dismissed = false;
      if (next === 'mini') closeCard();
    }
    address = nextAddress;
    const blockedShorts = next === 'shorts' && settings.shorts === 'block';
    const wantsCount = Boolean(next && L.tracks(settings) && !blockedShorts);
    route = wantsCount || blockedShorts ? next : '';
    if (playerEvents && (!route || wantsCount !== counting)) {
      finishSegment(Date.now());
      playerEvents.abort();
      playerEvents = null;
      if (counting) {
        try {
          chrome.storage.local.onChanged.removeListener(onUsageChange);
        } catch (e) { /* the extension was reloaded under this page */ }
      }
      unsubscribeVideo();
      unsubscribeVideo = null;
      playingVideo = null;
      waiting = new WeakSet();
      requestedDay = null;
      counting = false;
      UI.removePlayer();
    }
    if (route && !playerEvents) {
      counting = wantsCount;
      playerEvents = new AbortController();
      const options = { capture: true, signal: playerEvents.signal };
      const types = ['play', 'playing'];
      if (counting) {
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

  function applyRecord(next) {
    record = next;
    settings = L.resolve(record, Date.now());
    if (!L.tracks(settings)) requestedDay = null;
    if (L.tracks(settings) || settings.shorts === 'block') {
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
    if (unsubscribeSettings) return;
    const version = ++recordVersion;
    unsubscribeSettings = L.onChange(function (next) {
      recordVersion++;
      applyRecord(next);
    });
    L.readRecord().then(function (next) {
      if (recordVersion === version) applyRecord(next);
    }).catch(function () {});
  }

  function teardown() {
    recordVersion++;
    if (unsubscribeSettings) unsubscribeSettings();
    unsubscribeSettings = null;
    applyRecord(null);
    UI.removePlayer();
  }

  VTX.youtubeLimits = { init, teardown };
})();
