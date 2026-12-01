(function () {
  'use strict';

  var VTX = globalThis.VTX || {};

  var ACTIONS = [
    ['moveUp', 'Move up'],
    ['moveDown', 'Move down'],
    ['moveLeft', 'Move left'],
    ['moveRight', 'Move right'],
    ['zoomIn', 'Zoom in'],
    ['zoomOut', 'Zoom out'],
    ['reset', 'Reset'],
    ['toggleAutoAlign', 'Toggle auto align'],
    ['hideCursorNow', 'Hide cursor now']
  ];

  var CODE_SYMBOLS = {
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Equal: '=',
    Minus: '−',
    Space: '␣',
    Escape: 'Esc',
    Enter: '⏎',
    Backspace: '⌫',
    Tab: '⇥'
  };

  function codeLabel(code) {
    if (!code) return '?';
    if (CODE_SYMBOLS[code]) return CODE_SYMBOLS[code];
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (/^Numpad/.test(code)) return code.slice(6);
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
    return code;
  }

  function comboLabel(combo) {
    if (!combo || !combo.code) return '—';
    var parts = [];
    if (combo.ctrl) parts.push('⌃');
    if (combo.alt) parts.push('⌥');
    if (combo.shift) parts.push('⇧');
    if (combo.meta) parts.push('⌘');
    parts.push(codeLabel(combo.code));
    return parts.join('');
  }

  var els = {
    host: document.getElementById('host'),
    main: document.getElementById('main'),
    empty: document.getElementById('empty'),
    keys: document.getElementById('keys'),
    features: document.getElementById('features'),
    siteLabel: document.getElementById('siteLabel'),
    siteEnabled: document.getElementById('siteEnabled'),
    oncePill: document.getElementById('oncePill'),
    autoAlign: document.getElementById('autoAlign'),
    cursorHide: document.getElementById('cursorHide'),
    enableOnce: document.getElementById('enableOnce'),
    openSites: document.getElementById('openSites'),
    openOptions: document.getElementById('openOptions'),
    displaySize: document.getElementById('displaySize'),
    displayMeta: document.getElementById('displayMeta'),
    recalcDisplay: document.getElementById('recalcDisplay')
  };

  /* Everything the click handlers need is precomputed here: chrome discards the
     user gesture if permissions.request() is not the first await in the chain. */
  var state = {
    hostname: null,
    url: null,
    tabId: null,
    scope: 'host',
    pattern: null,       // pattern derived for the current scope choice
    activePattern: null, // pattern this url is currently enabled under, if any
    enabled: false,
    once: false,         // activeTab injection for this tab, not persisted
    count: 0
  };
  var writing = false;
  var refreshYouTube = null;

  function sites() {
    return VTX.sites || null;
  }

  function sendMessage(msg) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(msg, function (res) {
          if (chrome.runtime.lastError) return resolve(null);
          resolve(res || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function showUnsupported(message) {
    els.host.textContent = '';
    els.main.hidden = true;
    els.empty.hidden = false;
    els.empty.textContent = message || 'No controllable page';
    els.enableOnce.hidden = true;
  }

  function isHttpUrl(url) {
    try {
      var parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch (e) {
      return false;
    }
  }

  function activeTabHostname() {
    return new Promise(function (resolve) {
      try {
        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
          if (chrome.runtime.lastError || !tabs || !tabs.length) return resolve(null);
          var tab = tabs[0];
          var url = tab && tab.url;
          if (!url) return resolve(null);
          try {
            var parsed = new URL(url);
            resolve({
              hostname: parsed.hostname || null,
              url: url,
              tabId: typeof tab.id === 'number' ? tab.id : null
            });
          } catch (e) {
            resolve(null);
          }
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  /* ---------- opt-in ---------- */

  function derivePattern(scope) {
    var s = sites();
    if (!s || !state.url) return null;
    try {
      return s.derivePattern(state.url, scope) || null;
    } catch (e) {
      return null;
    }
  }

  function hostLabel(pattern) {
    var s = sites();
    if (pattern && s && typeof s.hostOf === 'function') {
      try {
        var host = s.hostOf(pattern);
        if (host) return host;
      } catch (e) {
        /* fall through to the raw hostname */
      }
    }
    return state.hostname || 'this site';
  }

  function coversUrl(pattern) {
    var s = sites();
    if (s && typeof s.matchesUrl === 'function') {
      try {
        return !!s.matchesUrl(pattern, state.url);
      } catch (e) {
        /* fall through to the derived pattern */
      }
    }
    return pattern === state.pattern;
  }

  function loadSites() {
    return sendMessage({ type: 'VTX_LIST_SITES' }).then(async function (res) {
      var map = (res && res.sites) || {};
      var patterns = Object.keys(map);
      state.count = patterns.length;
      state.activePattern = null;
      for (var i = 0; i < patterns.length; i++) {
        if (coversUrl(patterns[i])) {
          state.activePattern = patterns[i];
          break;
        }
      }
      state.enabled = !!state.activePattern;
      state.required = state.enabled && !!map[state.activePattern].required;
      if (state.enabled) {
        state.once = false;
        var entry = map[state.activePattern] || {};
        state.scope = entry.scope === 'host' ? 'host' : 'domain';
      } else {
        // A one-time grant can outlive the popup that enabled it.
        const status = await chrome.tabs.sendMessage(state.tabId, { type: 'VTX_CONTENT_STATUS' }, { frameId: 0 })
          .catch(function () { return null; });
        state.once = !!(status && status.running);
      }
      state.pattern = derivePattern(state.scope);
    });
  }

  function render() {
    var pattern = state.activePattern || state.pattern;
    els.siteLabel.textContent = 'Enable on ' + hostLabel(pattern);
    els.siteLabel.title = pattern || '';
    els.siteEnabled.checked = state.enabled;
    els.siteEnabled.disabled = !!state.required;
    els.oncePill.hidden = !(state.once && !state.enabled);

    /* content scripts read the sync settings, so a one-shot injection makes the
       feature rows live too — just without a persisted site entry. */
    var live = state.enabled || state.once;
    els.features.classList.toggle('dim', !live);
    els.autoAlign.disabled = !live;
    els.cursorHide.disabled = !live;

    els.enableOnce.hidden = live;
    els.openSites.textContent = 'Sites (' + state.count + ')';
    if (refreshYouTube) refreshYouTube();
  }

  function requestEnable() {
    var pattern = state.pattern;
    if (!pattern) {
      els.siteEnabled.checked = false;
      return;
    }
    var scope = state.scope;
    var host = hostLabel(pattern);
    var tabId = state.tabId;
    try {
      /* first call in the handler: no await may precede it. Pre-seeded sites
         already hold the permission, so this resolves true without a prompt. */
      chrome.permissions.request({ origins: [pattern] }, function (granted) {
        if (chrome.runtime.lastError || !granted) {
          els.siteEnabled.checked = false;
          return;
        }
        sendMessage({
          type: 'VTX_ENABLE_SITE',
          pattern: pattern,
          host: host,
          scope: scope,
          tabId: tabId
        }).then(function (res) {
          if (!res || !res.ok) {
            els.siteEnabled.checked = false;
            return;
          }
          state.once = false;
          return loadSites().then(render);
        });
      });
    } catch (e) {
      els.siteEnabled.checked = false;
    }
  }

  function requestDisable() {
    var pattern = state.activePattern || state.pattern;
    if (!pattern) {
      render();
      return;
    }
    sendMessage({ type: 'VTX_DISABLE_SITE', pattern: pattern }).then(function (res) {
      if (!res || !res.ok) {
        els.siteEnabled.checked = true;
        return;
      }
      return loadSites().then(render);
    });
  }

  function enableOnce() {
    if (state.tabId === null) return;
    sendMessage({ type: 'VTX_INJECT_ONCE', tabId: state.tabId }).then(function (res) {
      if (!res || !res.ok) return;
      state.once = true;
      render();
    });
  }

  function watchSites() {
    try {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local' || !changes || !changes.sites) return;
        loadSites().then(render);
      });
    } catch (e) {
      /* storage events unavailable */
    }
  }

  /* ---------- features ---------- */

  function wireYouTubeLimits() {
    const api = VTX.youtubePrefs;
    if (!api.isYouTubeHost(state.hostname)) return;
    const section = document.getElementById('youtubeLimits');
    const time = document.getElementById('youtubeTime');
    const shorts = document.getElementById('youtubeShorts');
    let prefs = null;
    let revision = 0;
    let midnightTimer = null;

    refreshYouTube = async function (ledger) {
      if (!prefs) return;
      const current = ++revision;
      clearTimeout(midnightTimer);
      section.hidden = false;
      if (!state.enabled && !state.once) {
        time.textContent = 'Enable VideoTune on this site to use limits.';
        shorts.textContent = '';
        return;
      }
      shorts.textContent = prefs.blockShorts ? 'Shorts blocked' : 'Shorts allowed';
      if (!prefs.dailyMinutes) {
        time.textContent = 'No daily watch limit';
        return;
      }
      const snapshot = ledger && ledger.dayStartMs <= Date.now() && Date.now() < ledger.nextResetMs
        ? ledger
        : await sendMessage({ type: 'VTX_YT_USAGE' });
      if (current !== revision) return;
      if (!snapshot || !Number.isFinite(snapshot.usedMs)) {
        time.textContent = 'Watch time unavailable';
        return;
      }
      const left = Math.ceil(prefs.dailyMinutes - snapshot.usedMs / 60000);
      time.textContent = left <= 0 ? 'Daily limit reached' : 'About ' + left + ' min left today';
      if (snapshot.nextResetMs > Date.now()) {
        midnightTimer = setTimeout(refreshYouTube, snapshot.nextResetMs - Date.now());
      }
    };
    function update(next) {
      prefs = next;
      refreshYouTube();
    }
    api.onChange(update);
    api.read().then(function (initial) {
      if (!prefs) update(initial);
    }, function () {
      if (prefs) return;
      section.hidden = false;
      time.textContent = 'YouTube limits unavailable';
    });
    chrome.storage.local.onChanged.addListener(function (changes) {
      if (changes.youtubeUsage && prefs && prefs.dailyMinutes) refreshYouTube(changes.youtubeUsage.newValue);
    });
  }

  function renderKeys(keybinds) {
    els.keys.textContent = '';
    ACTIONS.forEach(function (entry) {
      var li = document.createElement('li');
      var name = document.createElement('span');
      name.textContent = entry[1];
      var kbd = document.createElement('span');
      kbd.className = 'kbd';
      kbd.textContent = comboLabel(keybinds && keybinds[entry[0]]);
      li.appendChild(name);
      li.appendChild(kbd);
      els.keys.appendChild(li);
    });
  }

  function refresh() {
    if (!state.hostname) return Promise.resolve();
    return VTX.settings.effective(state.hostname).then(function (eff) {
      els.autoAlign.checked = !!eff.autoAlign;
      els.cursorHide.checked = !!eff.cursorHide;
      renderKeys(eff.keybinds);
      els.main.hidden = false;
      els.empty.hidden = true;
    }).catch(function () {
      showUnsupported('Settings unavailable');
    });
  }

  function bindToggle(input, key) {
    input.addEventListener('change', function () {
      if (!state.hostname) return;
      var patch = {};
      patch[key] = input.checked;
      writing = true;
      VTX.settings.setDomain(state.hostname, patch).then(function (ok) {
        if (ok === false) input.checked = !input.checked;
        writing = false;
      });
    });
  }

  els.siteEnabled.addEventListener('change', function () {
    if (els.siteEnabled.checked) requestEnable();
    else requestDisable();
  });

  els.enableOnce.addEventListener('click', enableOnce);

  els.openSites.addEventListener('click', function () {
    try {
      chrome.runtime.openOptionsPage();
      window.close();
    } catch (e) {
      /* ignore */
    }
  });

  els.openOptions.addEventListener('click', function () {
    try {
      chrome.runtime.openOptionsPage();
      window.close();
    } catch (e) {
      /* ignore */
    }
  });

  /* ---------- display profile ---------- */

  var recalcLabelTimer = 0;

  function measureFromTab() {
    return new Promise(function (resolve) {
      if (state.tabId == null) return resolve(null);
      try {
        chrome.tabs.sendMessage(state.tabId, { type: 'VTX_DISPLAY_MEASURE' }, function (res) {
          if (chrome.runtime.lastError) return resolve(null);
          resolve(res && res.ok && res.display ? res.display : null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function renderDisplay(profile) {
    if (!VTX.displays || !els.displaySize) return;
    var d = profile || VTX.displays.current();
    els.displaySize.textContent = VTX.displays.sizeLabel(d);
    if (els.displayMeta) els.displayMeta.textContent = VTX.displays.metaLabel(d);
  }

  function refreshDisplay() {
    if (!VTX.displays) return Promise.resolve();
    return VTX.displays.ensure().then(function (d) {
      renderDisplay(d);
      return d;
    }).catch(function () {
      renderDisplay(VTX.displays.measure());
    });
  }

  function recalcDisplay() {
    if (!VTX.displays || !els.recalcDisplay) return;
    els.recalcDisplay.disabled = true;
    var pop = VTX.displays.measure();
    measureFromTab().then(function (tabSnap) {
      var snap = VTX.displays.prefer(tabSnap, pop) || pop;
      return VTX.displays.upsert(snap, true);
    }).then(function (d) {
      renderDisplay(d);
      els.recalcDisplay.textContent = 'Saved';
      if (recalcLabelTimer) clearTimeout(recalcLabelTimer);
      recalcLabelTimer = setTimeout(function () {
        els.recalcDisplay.textContent = 'Recalc';
        els.recalcDisplay.disabled = false;
      }, 900);
    }).catch(function () {
      els.recalcDisplay.disabled = false;
    });
  }

  if (els.recalcDisplay) {
    els.recalcDisplay.addEventListener('click', recalcDisplay);
  }

  function start() {
    if (!VTX.settings) {
      showUnsupported('Settings unavailable');
      return;
    }
    bindToggle(els.autoAlign, 'autoAlign');
    bindToggle(els.cursorHide, 'cursorHide');

    activeTabHostname().then(function (info) {
      if (!info || !isHttpUrl(info.url)) {
        showUnsupported('No controllable page');
        return;
      }
      state.hostname = info.hostname;
      state.url = info.url;
      state.tabId = info.tabId;
      state.pattern = derivePattern(state.scope);
      if (!state.pattern) {
        showUnsupported('No controllable page');
        return;
      }
      els.host.textContent = state.hostname;
      els.host.title = state.hostname;
      wireYouTubeLimits();
      render();
      loadSites().then(render);
      refresh();
      refreshDisplay();
      watchSites();
      try {
        VTX.settings.onChange(function () {
          if (!writing) refresh();
        });
      } catch (e) {
        /* ignore */
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
