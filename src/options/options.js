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
    ['reset', 'Reset transform'],
    ['toggleAutoAlign', 'Toggle auto align'],
    ['hideCursorNow', 'Hide cursor now']
  ];

  var NUMBERS = [
    { id: 'cursorIdleMs', min: 500, max: 10000, step: 100, int: true },
    { id: 'zoomStep', min: 0.02, max: 0.5, step: 0.01, int: false },
    { id: 'moveStepPx', min: 5, max: 200, step: 1, int: true }
  ];

  var BOOLEANS = ['cursorHideDefault', 'autoAlignDefault'];

  var MODIFIER_CODES = {
    ShiftLeft: 1, ShiftRight: 1,
    ControlLeft: 1, ControlRight: 1,
    AltLeft: 1, AltRight: 1,
    MetaLeft: 1, MetaRight: 1,
    CapsLock: 1
  };

  var CODE_SYMBOLS = {
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Equal: '=',
    Minus: '−',
    Space: '␣',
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

  var toastEl = document.getElementById('toast');
  var keybindsEl = document.getElementById('keybinds');
  var domainsEl = document.getElementById('domains');
  var siteListEl = document.getElementById('siteList');
  var resetKeysBtn = document.getElementById('resetKeys');
  var displayListEl = document.getElementById('displayList');
  var recalcDisplayBtn = document.getElementById('recalcDisplay');

  var state = { global: null, domains: {}, sites: {} };
  var recording = null; // { action, row, kbd }
  var toastTimer = null;
  var writing = 0;

  function flashSaved() {
    if (!toastEl) return;
    toastEl.hidden = false;
    toastEl.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('show');
    }, 1100);
  }

  function saveGlobal(patch) {
    writing++;
    return VTX.settings.setGlobal(patch).then(function () {
      Object.keys(patch).forEach(function (k) { state.global[k] = patch[k]; });
      flashSaved();
    }).catch(function () {
      /* ignore */
    }).then(function () {
      writing--;
    });
  }

  function wireYouTubeLimits() {
    const prefs = VTX.youtubePrefs;
    const enabled = document.getElementById('dailyLimitEnabled');
    const minutes = document.getElementById('dailyLimitMinutes');
    const shorts = document.getElementById('blockShorts');
    const error = document.getElementById('limitError');
    let saved = null;

    function render(next) {
      if (!saved || next.dailyMinutes !== saved.dailyMinutes) {
        enabled.checked = next.dailyMinutes > 0;
        minutes.disabled = !enabled.checked;
        if (enabled.checked) minutes.value = String(next.dailyMinutes);
      }
      shorts.checked = next.blockShorts;
      enabled.disabled = false;
      shorts.disabled = false;
      saved = next;
    }

    function showError(message) {
      error.textContent = message;
      error.hidden = false;
    }

    async function save(operation) {
      error.hidden = true;
      try {
        await operation;
        flashSaved();
      } catch (e) {
        const previous = saved;
        saved = null;
        render(previous);
        showError("Couldn't save this change. Try again.");
      }
    }

    enabled.addEventListener('change', function () {
      if (!minutes.validity.valid || !minutes.value) minutes.value = String(saved.dailyMinutes || 30);
      minutes.disabled = !enabled.checked;
      save(prefs.setDailyMinutes(enabled.checked ? minutes.valueAsNumber : 0));
    });
    minutes.addEventListener('change', function () {
      if (!minutes.validity.valid) {
        minutes.value = String(saved.dailyMinutes || 30);
        showError('Enter a whole number of minutes from 1 to 1440.');
        return;
      }
      save(prefs.setDailyMinutes(minutes.valueAsNumber));
    });
    shorts.addEventListener('change', function () {
      save(prefs.setBlockShorts(shorts.checked));
    });
    prefs.onChange(render);
    prefs.read().then(function (initial) {
      if (!saved) render(initial);
    }, function () {
      if (!saved) showError("Couldn't load your YouTube limits. Reopen Options to try again.");
    });
  }

  /* ---------- defaults ---------- */

  function renderDefaults() {
    BOOLEANS.forEach(function (id) {
      var el = document.getElementById(id);
      if (el && document.activeElement !== el) el.checked = !!state.global[id];
    });
    NUMBERS.forEach(function (spec) {
      var el = document.getElementById(spec.id);
      if (el && document.activeElement !== el) el.value = String(state.global[spec.id]);
    });
  }

  function clamp(n, min, max) {
    return n < min ? min : (n > max ? max : n);
  }

  function wireDefaults() {
    BOOLEANS.forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', function () {
        var patch = {};
        patch[id] = el.checked;
        saveGlobal(patch);
      });
    });

    NUMBERS.forEach(function (spec) {
      var el = document.getElementById(spec.id);
      if (!el) return;
      el.addEventListener('change', function () {
        var raw = parseFloat(el.value);
        if (!isFinite(raw)) {
          el.value = String(state.global[spec.id]);
          return;
        }
        var value = clamp(raw, spec.min, spec.max);
        if (spec.int) value = Math.round(value);
        else value = Math.round(value * 100) / 100;
        el.value = String(value);
        if (value === state.global[spec.id]) return;
        var patch = {};
        patch[spec.id] = value;
        saveGlobal(patch);
      });
    });
  }

  /* ---------- keybinds ---------- */

  function stopRecording() {
    if (!recording) return;
    recording.row.classList.remove('recording');
    recording.kbd.textContent = comboLabel(state.global.keybinds[recording.action]);
    recording.btn.textContent = 'Change';
    recording = null;
  }

  function renderKeybinds() {
    if (recording) return; // don't yank the row out from under the user
    keybindsEl.textContent = '';
    var keybinds = state.global.keybinds || {};

    ACTIONS.forEach(function (entry) {
      var action = entry[0];
      var row = document.createElement('div');
      row.className = 'kb-row';

      var name = document.createElement('span');
      name.className = 'kb-name';
      name.textContent = entry[1];

      var kbd = document.createElement('span');
      kbd.className = 'kbd';
      kbd.textContent = comboLabel(keybinds[action]);

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = 'Change';
      btn.addEventListener('click', function () {
        if (recording && recording.action === action) {
          stopRecording();
          return;
        }
        stopRecording();
        recording = { action: action, row: row, kbd: kbd, btn: btn };
        row.classList.add('recording');
        kbd.textContent = 'press keys…';
        btn.textContent = 'Cancel';
      });

      row.appendChild(name);
      row.appendChild(kbd);
      row.appendChild(btn);
      keybindsEl.appendChild(row);
    });
  }

  function onRecordKeydown(e) {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();

    if (e.code === 'Escape') {
      stopRecording();
      return;
    }
    if (MODIFIER_CODES[e.code]) return; // bare modifier: keep waiting

    var action = recording.action;
    var combo = {
      code: e.code,
      alt: !!e.altKey,
      shift: !!e.shiftKey,
      ctrl: !!e.ctrlKey,
      meta: !!e.metaKey
    };

    var next = {};
    Object.keys(state.global.keybinds || {}).forEach(function (k) {
      next[k] = state.global.keybinds[k];
    });
    next[action] = combo;

    stopRecording();
    state.global.keybinds = next;
    saveGlobal({ keybinds: next }).then(renderKeybinds);
    renderKeybinds();
  }

  function wireKeybinds() {
    window.addEventListener('keydown', onRecordKeydown, true);
    if (resetKeysBtn) {
      resetKeysBtn.addEventListener('click', function () {
        stopRecording();
        var defaults = {};
        var src = (VTX.constants && VTX.constants.DEFAULT_KEYBINDS) || {};
        Object.keys(src).forEach(function (k) {
          var c = src[k];
          defaults[k] = {
            code: c.code, alt: !!c.alt, shift: !!c.shift, ctrl: !!c.ctrl, meta: !!c.meta
          };
        });
        state.global.keybinds = defaults;
        renderKeybinds();
        saveGlobal({ keybinds: defaults });
      });
    }
  }

  /* ---------- enabled sites ---------- */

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

  function plainTag(label) {
    var el = document.createElement('span');
    el.className = 'tag';
    el.textContent = label;
    return el;
  }

  function siteHost(pattern, entry) {
    if (entry && entry.host) return entry.host;
    if (VTX.sites && typeof VTX.sites.hostOf === 'function') {
      try {
        var host = VTX.sites.hostOf(pattern);
        if (host) return host;
      } catch (e) {
        /* fall through to the raw pattern */
      }
    }
    return pattern;
  }

  function renderSites() {
    if (!siteListEl) return;
    siteListEl.textContent = '';
    var patterns = Object.keys(state.sites || {}).sort(function (a, b) {
      return siteHost(a, state.sites[a]).localeCompare(siteHost(b, state.sites[b]));
    });

    if (!patterns.length) {
      var empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'No sites enabled yet.';
      siteListEl.appendChild(empty);
      return;
    }

    patterns.forEach(function (pattern) {
      var entry = state.sites[pattern] || {};
      var row = document.createElement('div');
      row.className = 'dom-row';

      var name = document.createElement('span');
      name.className = 'dom-host';
      name.textContent = siteHost(pattern, entry);
      name.title = pattern;

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn danger';
      btn.textContent = entry.required ? 'Built-in' : 'Remove';
      btn.disabled = !!entry.required;
      btn.addEventListener('click', function () {
        btn.disabled = true;
        sendMessage({ type: 'VTX_DISABLE_SITE', pattern: pattern }).then(function (res) {
          btn.disabled = false;
          if (!res || !res.ok) return;
          delete state.sites[pattern];
          renderSites();
          flashSaved();
        });
      });

      row.appendChild(name);
      if (entry.scope === 'host') row.appendChild(plainTag('this host only'));
      if (entry.required) row.appendChild(plainTag('built-in'));
      row.appendChild(btn);
      siteListEl.appendChild(row);
    });
  }

  function loadSites() {
    return sendMessage({ type: 'VTX_LIST_SITES' }).then(function (res) {
      state.sites = (res && res.sites) || {};
      renderSites();
    });
  }

  function watchSites() {
    try {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local' || !changes || !changes.sites) return;
        loadSites();
      });
    } catch (e) {
      /* storage events unavailable */
    }
  }

  /* ---------- per-site ---------- */

  function tag(label, value) {
    var el = document.createElement('span');
    var text;
    if (value === true) { el.className = 'tag on'; text = label + ': on'; }
    else if (value === false) { el.className = 'tag off'; text = label + ': off'; }
    else { el.className = 'tag'; text = label + ': default'; }
    el.textContent = text;
    return el;
  }

  function renderDomains() {
    domainsEl.textContent = '';
    var hosts = Object.keys(state.domains || {}).sort();

    if (!hosts.length) {
      var empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'No per-site overrides yet.';
      domainsEl.appendChild(empty);
      return;
    }

    hosts.forEach(function (host) {
      var entry = state.domains[host] || {};
      var row = document.createElement('div');
      row.className = 'dom-row';

      var name = document.createElement('span');
      name.className = 'dom-host';
      name.textContent = host;
      name.title = host;

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn danger';
      btn.textContent = 'Remove';
      btn.addEventListener('click', function () {
        writing++;
        VTX.settings.clearDomain(host).then(function () {
          delete state.domains[host];
          renderDomains();
          flashSaved();
        }).catch(function () {
          /* ignore */
        }).then(function () {
          writing--;
        });
      });

      row.appendChild(name);
      row.appendChild(tag('auto align', entry.autoAlign));
      row.appendChild(tag('cursor hide', entry.cursorHide));
      row.appendChild(btn);
      domainsEl.appendChild(row);
    });
  }

  /* ---------- displays ---------- */

  function renderDisplays(list) {
    if (!displayListEl || !VTX.displays) return;
    displayListEl.textContent = '';
    var currentId = '';
    try {
      currentId = (VTX.displays.current() || {}).id || '';
    } catch (e) {
      currentId = '';
    }

    if (!list || !list.length) {
      var empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'No displays saved yet. Open the popup on a video page to add this screen.';
      displayListEl.appendChild(empty);
      return;
    }

    list.forEach(function (d) {
      var row = document.createElement('div');
      row.className = 'dom-row';

      var name = document.createElement('span');
      name.className = 'dom-host';
      name.textContent = VTX.displays.sizeLabel(d);
      name.title = d.id;

      var px = document.createElement('span');
      px.className = 'tag';
      px.textContent = (d.pxWidth || '?') + '×' + (d.pxHeight || '?') + ' · ' + (d.dpr || '?') + '×';

      var inset = document.createElement('span');
      inset.className = d.topInset > 0 ? 'tag on' : 'tag';
      inset.textContent = d.topInset > 0 ? d.topInset + 'px inset' : 'no inset';

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn danger';
      btn.textContent = 'Remove';
      btn.addEventListener('click', function () {
        btn.disabled = true;
        VTX.displays.remove(d.id).then(function () {
          loadDisplays();
          flashSaved();
        }).catch(function () {
          btn.disabled = false;
        });
      });

      row.appendChild(name);
      if (d.id === currentId) row.appendChild(plainTag('this display'));
      row.appendChild(px);
      row.appendChild(inset);
      row.appendChild(btn);
      displayListEl.appendChild(row);
    });
  }

  function loadDisplays() {
    if (!VTX.displays) return Promise.resolve();
    return VTX.displays.ensure().then(function () {
      return VTX.displays.list();
    }).then(renderDisplays).catch(function () {
      /* ignore */
    });
  }

  function watchDisplays() {
    try {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local' || !changes || !changes.displays) return;
        loadDisplays();
      });
    } catch (e) {
      /* storage events unavailable */
    }
  }

  function wireDisplays() {
    if (!recalcDisplayBtn || !VTX.displays) return;
    recalcDisplayBtn.addEventListener('click', function () {
      recalcDisplayBtn.disabled = true;
      VTX.displays.recalculate().then(function () {
        return loadDisplays();
      }).then(function () {
        flashSaved();
      }).catch(function () {
        /* ignore */
      }).then(function () {
        recalcDisplayBtn.disabled = false;
      });
    });
  }

  /* ---------- boot ---------- */

  function load() {
    return VTX.settings.load().then(function (data) {
      state.global = data.global;
      state.domains = data.domains || {};
      renderDefaults();
      renderKeybinds();
      renderDomains();
    }).catch(function () {
      /* ignore */
    });
  }

  function start() {
    wireYouTubeLimits();
    loadSites();
    watchSites();
    loadDisplays();
    watchDisplays();
    wireDisplays();
    if (!VTX.settings) return;
    wireDefaults();
    wireKeybinds();
    load();
    try {
      VTX.settings.onChange(function () {
        if (writing) return;
        load();
      });
    } catch (e) {
      /* ignore */
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
