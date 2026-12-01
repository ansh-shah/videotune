(function () {
  'use strict';

  const VTX = globalThis.VTX;
  const { sendMessage, comboLabel, el, brandMark } = VTX.ui;
  const L = VTX.limits;
  const $ = id => document.getElementById(id);

  /* Everything the click handlers need is precomputed here: chrome discards the
     user gesture if permissions.request() is not the first await in the chain. */
  const state = {
    hostname: null,
    url: null,
    tabId: null,
    pattern: null,       // pattern a new grant would use
    activePattern: null, // pattern this url is currently enabled under, if any
    enabled: false,
    once: false,         // activeTab injection for this tab, not persisted
    locked: false
  };

  function showEmpty(title, text) {
    $('main').hidden = true;
    $('empty').hidden = false;
    if (title) $('emptyTitle').textContent = title;
    if (text) $('emptyText').textContent = text;
  }

  // ------------------------------------------------------------------- site --

  async function loadSites() {
    const reply = await sendMessage({ type: 'VTX_LIST_SITES' });
    const sites = (reply && reply.sites) || {};
    state.activePattern = Object.keys(sites).find(p => VTX.sites.matchesUrl(p, state.url)) || null;
    state.enabled = !!state.activePattern;
    if (state.enabled) {
      state.once = false;
    } else {
      // A one-time grant can outlive the popup that enabled it.
      const status = await chrome.tabs.sendMessage(state.tabId, { type: 'VTX_CONTENT_STATUS' }, { frameId: 0 })
        .catch(() => null);
      state.once = !!(status && status.running);
    }
    render();
  }

  function render() {
    const live = state.enabled || state.once;
    $('siteLabel').textContent = state.hostname;
    $('siteEnabled').checked = state.enabled;
    $('siteEnabled').disabled = state.locked && state.enabled;
    $('siteNote').textContent = state.locked && state.enabled ? 'Locked on with your watch limits'
      : state.enabled ? 'On' : state.once ? 'On for this visit' : 'Off';
    $('off').hidden = live;
    $('offTitle').textContent = 'VideoTune is off on ' + state.hostname;
    $('features').hidden = !live;
    renderTime();
    if (live) refreshFrame();
    $('main').hidden = false;
  }

  function enable() {
    const { pattern, tabId } = state;
    $('siteEnabled').checked = false;
    /* first call in the handler: no await may precede it. Built-in sites
       already hold the permission, so this resolves true without a prompt. */
    chrome.permissions.request({ origins: [pattern] }, async function (granted) {
      if (chrome.runtime.lastError || !granted) return render();
      const reply = await sendMessage({ type: 'VTX_ENABLE_SITE', pattern, host: VTX.sites.hostOf(pattern), scope: 'host', tabId });
      if (!reply || !reply.ok) $('siteNote').textContent = 'Couldn\'t turn on here. Reload the page and try again.';
      else await loadSites();
    });
  }

  async function disable() {
    const reply = await sendMessage({ type: 'VTX_DISABLE_SITE', pattern: state.activePattern });
    if (reply && reply.reason === 'locked') state.locked = true;
    await loadSites();
  }

  async function enableOnce() {
    const reply = await sendMessage({ type: 'VTX_INJECT_ONCE', tabId: state.tabId });
    if (!reply || !reply.ok) {
      $('siteNote').textContent = 'This page doesn\'t allow extensions.';
      return;
    }
    state.once = true;
    render();
  }

  // ------------------------------------------------------------------- time --

  let record;
  let limitsFailed = false;
  let day = null;
  let timeTimer = null;

  function shortsText(settings, today) {
    if (settings.shorts === 'block') return 'Shorts blocked';
    if (settings.shorts !== 'limit') return '';
    const left = Math.max(0, Math.ceil(L.shortsLeft(settings, today) / L.MINUTE));
    return L.duration(left) + ' of Shorts left';
  }

  function bedtimeText(settings, now) {
    const bed = L.bedtime(settings, now);
    if (!settings.bedtime || bed.changesAt === Infinity) return '';
    if (bed.active) return (now < (day && day.passUntil || 0) ? 'Bedtime until ' : 'Until ') + L.clock(settings.bedEnd);
    return bed.changesAt - now < 3 * 3600000 ? 'Bedtime at ' + L.clock(settings.bedStart) : '';
  }

  function renderTime() {
    clearTimeout(timeTimer);
    const onYouTube = L.isYouTubeHost(state.hostname) && (state.enabled || state.once);
    const loaded = record !== undefined;
    const now = Date.now();
    const settings = L.resolve(record || null, now);
    const active = L.restricts(settings) || settings.history;
    $('time').hidden = !onYouTube || limitsFailed || !loaded || !active;
    $('quick').hidden = !onYouTube || limitsFailed || !loaded || active;
    if ($('time').hidden) return;

    const today = day && day.dayStartMs <= now && now < day.nextResetMs ? day : { ...L.dayBounds(now), usedMs: 0 };
    const limit = L.dayLimit(settings, now);
    const left = L.dailyLeft(settings, today);
    const bed = L.bedtime(settings, now);
    const bedNow = bed.active && now >= (today.passUntil || 0);
    const over = left <= 0 || bedNow;
    const used = today.usedMs / L.MINUTE;

    $('time').classList.toggle('over', over);
    $('timeLeft').textContent = bedNow ? 'Bedtime'
      : left <= 0 ? 'Time\'s up today'
      : Number.isFinite(left) ? L.duration(Math.ceil(left / L.MINUTE)) + ' left'
      : L.tracks(settings) ? L.duration(Math.floor(used)) + ' today' : 'No daily limit';
    $('timeMeter').hidden = limit === null;
    if (limit !== null) {
      const total = limit * L.MINUTE + (today.bonusMs || 0);
      $('timeMeter').firstElementChild.style.width = (total > 0 ? Math.min(100, 100 * today.usedMs / total) : 100) + '%';
    }
    const parts = [];
    if (limit === 0) parts.push('Today is set to no YouTube');
    else if (limit !== null) parts.push(L.duration(Math.floor(used)) + ' of ' + L.duration(limit) + ' used');
    parts.push(shortsText(settings, today), bedtimeText(settings, now));
    if (limit && settings.extensions) {
      const n = L.extensionsLeft(settings, today);
      parts.push(n + (n === 1 ? ' extension left' : ' extensions left'));
    }
    $('timeMeta').textContent = parts.filter(Boolean).join(', ');
    timeTimer = setTimeout(loadDay, 30000);
  }

  async function loadDay() {
    const reply = await sendMessage({ type: 'VTX_YT_USAGE' });
    if (reply && reply.ok) day = reply;
    renderTime();
  }

  function applyRecord(next) {
    record = next;
    const settings = L.resolve(record, Date.now());
    state.locked = settings.lock && L.restricts(settings) && L.isYouTubeHost(state.hostname);
    render();
  }

  function wireTime() {
    if (!L.isYouTubeHost(state.hostname)) return;
    L.onChange(applyRecord);
    L.readRecord().then(function (next) {
      if (record === undefined) applyRecord(next);
    }, function () {
      limitsFailed = true;
      renderTime();
    });
    loadDay();
    chrome.storage.local.onChanged.addListener(function (changes) {
      if (!changes.youtubeUsage) return;
      day = changes.youtubeUsage.newValue;
      renderTime();
    });
    $('quickChips').addEventListener('click', async function (event) {
      const minutes = Number(event.target.dataset.minutes);
      if (!minutes) return;
      try {
        await L.save({ daily: true, minutes: Array(7).fill(minutes) });
      } catch (e) {
        $('quickError').textContent = 'Couldn\'t save the limit. Try again.';
        $('quickError').hidden = false;
      }
    });
  }

  // ---------------------------------------------------------------- framing --

  let frame = null;
  let frameId = null;
  let frameScale = 1;
  let sending = false;
  let queued = null;
  let drag = null;
  let pollTimer = null;

  /** The frame that holds the largest video on the page. */
  async function findFrame() {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: state.tabId, allFrames: true },
        func: () => (globalThis.VTX && globalThis.VTX.main && globalThis.VTX.main.frameInfo ? globalThis.VTX.main.frameInfo() : null)
      });
      let best = null;
      for (const r of results) if (r.result && (!best || r.result.area > best.result.area)) best = r;
      frameId = best ? best.frameId : null;
      return best ? best.result : null;
    } catch (e) {
      frameId = null;
      return null;
    }
  }

  async function refreshFrame() {
    clearTimeout(pollTimer);
    if (!drag && !sending) {
      const info = frameId === null ? await findFrame()
        : await chrome.tabs.sendMessage(state.tabId, { type: 'VTX_FRAME' }, { frameId }).catch(() => null);
      if (!info) frameId = null;
      if (!drag && !sending) {
        frame = info;
        drawFrame();
      }
    }
    clearTimeout(pollTimer);
    pollTimer = setTimeout(refreshFrame, 800);
  }

  function drawFrame() {
    const pad = $('pad');
    pad.classList.toggle('none', !frame);
    $('padScreen').hidden = !frame;
    $('padEmpty').hidden = !!frame;
    for (const id of ['zoomIn', 'zoomOut']) $(id).disabled = !frame;
    $('resetView').disabled = !frame || (frame.scale === 1 && frame.x === 0 && frame.y === 0);
    $('zoomValue').textContent = Math.round((frame ? frame.scale : 1) * 100) + '%';
    if (!frame) return;
    frameScale = Math.min((pad.clientWidth - 40) / frame.stageWidth, (pad.clientHeight - 34) / frame.stageHeight);
    $('padScreen').style.width = frame.stageWidth * frameScale + 'px';
    $('padScreen').style.height = frame.stageHeight * frameScale + 'px';
    const picture = $('padPicture').style;
    picture.width = frame.width * frameScale + 'px';
    picture.height = frame.height * frameScale + 'px';
    picture.transform = 'translate(-50%, -50%) translate(' + frame.x * frameScale + 'px, ' + (frame.y + frame.baseY) * frameScale + 'px) scale(' + frame.scale + ')';
  }

  async function push(message) {
    if (sending) {
      queued = message;
      return;
    }
    sending = true;
    const info = await chrome.tabs.sendMessage(state.tabId, { type: 'VTX_FRAME', ...message }, { frameId }).catch(() => null);
    sending = false;
    if (queued) {
      const next = queued;
      queued = null;
      push(next);
      return;
    }
    if (info && !drag) {
      frame = info;
      drawFrame();
    }
  }

  function setView(change) {
    if (!frame) return;
    frame = { ...frame, ...change };
    frame.scale = Math.min(VTX.constants.ZOOM_MAX, Math.max(VTX.constants.ZOOM_MIN, frame.scale));
    if (Math.abs(frame.scale - 1) < 0.01) frame.scale = 1;
    drawFrame();
    push({ view: { scale: frame.scale, x: frame.x, y: frame.y } });
  }

  function zoomBy(factor) {
    if (frame) setView({ scale: frame.scale * factor });
  }

  function resetView() {
    if (!frame) return;
    frame = { ...frame, scale: 1, x: 0, y: 0 };
    drawFrame();
    push({ reset: true });
  }

  function wirePad() {
    const pad = $('pad');
    pad.addEventListener('pointerdown', function (e) {
      if (!frame || e.button !== 0) return;
      pad.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, startX: frame.x, startY: frame.y };
    });
    pad.addEventListener('pointermove', function (e) {
      if (!drag) return;
      setView({ x: drag.startX + (e.clientX - drag.x) / frameScale, y: drag.startY + (e.clientY - drag.y) / frameScale });
    });
    for (const type of ['pointerup', 'pointercancel']) pad.addEventListener(type, function () { drag = null; });
    pad.addEventListener('dblclick', resetView);
    pad.addEventListener('wheel', function (e) {
      if (!frame) return;
      e.preventDefault();
      zoomBy(Math.exp(-e.deltaY / 400));
    }, { passive: false });
    pad.addEventListener('keydown', function (e) {
      const step = e.shiftKey ? 100 : 25;
      const moves = { ArrowUp: [0, -step], ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0] };
      if (moves[e.key] && frame) setView({ x: frame.x + moves[e.key][0], y: frame.y + moves[e.key][1] });
      else if (e.key === '+' || e.key === '=') zoomBy(1.1);
      else if (e.key === '-') zoomBy(1 / 1.1);
      else if (e.key === '0') resetView();
      else return;
      e.preventDefault();
    });
    $('zoomIn').addEventListener('click', () => zoomBy(1.1));
    $('zoomOut').addEventListener('click', () => zoomBy(1 / 1.1));
    $('resetView').addEventListener('click', resetView);
  }

  function renderHint(keybinds) {
    const hint = $('padHelp');
    hint.textContent = 'Drag or scroll above, or press';
    for (const [action, name] of [['moveUp', 'Move up'], ['zoomIn', 'Zoom in'], ['reset', 'Reset framing']]) {
      const key = el('kbd', '', comboLabel(keybinds[action]));
      key.title = name;
      hint.append(key);
    }
  }

  // --------------------------------------------------------------- features --

  let writing = false;

  async function refreshSettings() {
    const effective = await VTX.settings.effective(state.hostname);
    $('autoAlign').checked = !!effective.autoAlign;
    $('cursorHide').checked = !!effective.cursorHide;
    renderHint(effective.keybinds);
  }

  function bindToggle(id) {
    const input = $(id);
    input.addEventListener('change', async function () {
      writing = true;
      const saved = await VTX.settings.setDomain(state.hostname, { [id]: input.checked });
      if (saved === false) input.checked = !input.checked;
      writing = false;
    });
  }

  // ---------------------------------------------------------------- display --

  function renderDisplay(profile) {
    $('displaySize').textContent = 'This display: ' + VTX.displays.sizeLabel(profile);
    $('displayMeta').textContent = profile.topInset > 0 ? '(' + profile.topInset + ' px top inset)' : '';
  }

  async function recalcDisplay() {
    const button = $('recalcDisplay');
    button.disabled = true;
    const popup = VTX.displays.measure();
    const reply = await chrome.tabs.sendMessage(state.tabId, { type: 'VTX_DISPLAY_MEASURE' }).catch(() => null);
    const tab = reply && reply.ok && reply.display ? reply.display : null;
    try {
      renderDisplay(await VTX.displays.upsert(VTX.displays.prefer(tab, popup) || popup, true));
      button.textContent = 'Saved';
    } catch (e) {
      button.textContent = 'Try again';
    }
    setTimeout(function () {
      button.textContent = 'Remeasure';
      button.disabled = false;
    }, 1200);
  }

  // ------------------------------------------------------------------ start --

  async function start() {
    brandMark($('brand'));
    $('openOptions').addEventListener('click', function () {
      chrome.runtime.openOptionsPage();
      window.close();
    });

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = tab && tab.url;
    state.pattern = url ? VTX.sites.derivePattern(url) : null;
    if (!state.pattern || !/^https?:/.test(url)) return showEmpty();
    state.url = url;
    state.hostname = new URL(url).hostname;
    state.tabId = tab.id;

    $('siteEnabled').addEventListener('change', function () {
      if ($('siteEnabled').checked) enable();
      else disable();
    });
    $('enableSite').addEventListener('click', enable);
    $('enableOnce').addEventListener('click', enableOnce);
    $('recalcDisplay').addEventListener('click', recalcDisplay);
    bindToggle('autoAlign');
    bindToggle('cursorHide');
    wirePad();

    try {
      await refreshSettings();
    } catch (e) {
      return showEmpty('Settings unavailable', 'Close this and open VideoTune again.');
    }
    await loadSites();
    wireTime();
    VTX.displays.ensure().then(renderDisplay, () => renderDisplay(VTX.displays.measure()));
    chrome.storage.local.onChanged.addListener(function (changes) {
      if (changes.sites) loadSites();
    });
    VTX.settings.onChange(function () {
      if (!writing) refreshSettings();
    });
  }

  start();
})();
