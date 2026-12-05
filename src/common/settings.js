(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});
  const C = VTX.constants;

  function isObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function clone(v) {
    if (Array.isArray(v)) return v.map(clone);
    if (isObj(v)) {
      const out = {};
      for (const k in v) out[k] = clone(v[k]);
      return out;
    }
    return v;
  }

  function storageGet() {
    return new Promise(function (resolve) {
      try {
        chrome.storage.sync.get(['global', 'domains'], function (res) {
          if (chrome.runtime && chrome.runtime.lastError) resolve({});
          else resolve(res || {});
        });
      } catch (e) {
        resolve({});
      }
    });
  }

  function storageSet(obj) {
    return new Promise(function (resolve) {
      try {
        chrome.storage.sync.set(obj, function () {
          if (chrome.runtime && chrome.runtime.lastError) resolve(false);
          else resolve(true);
        });
      } catch (e) {
        resolve(false);
      }
    });
  }

  function mergeKeybinds(stored) {
    const defaults = C.DEFAULT_KEYBINDS;
    const out = {};
    for (const action in defaults) {
      const d = defaults[action];
      const s = isObj(stored) && isObj(stored[action]) ? stored[action] : null;
      out[action] = {
        code: s && typeof s.code === 'string' ? s.code : d.code,
        alt: s && typeof s.alt === 'boolean' ? s.alt : d.alt,
        shift: s && typeof s.shift === 'boolean' ? s.shift : d.shift,
        ctrl: s && typeof s.ctrl === 'boolean' ? s.ctrl : d.ctrl,
        meta: s && typeof s.meta === 'boolean' ? s.meta : d.meta,
        hold: s && typeof s.hold === 'boolean' ? s.hold : !!d.hold
      };
    }
    if (isObj(stored)) {
      for (const action in stored) {
        if (!(action in out) && isObj(stored[action])) out[action] = clone(stored[action]);
      }
    }
    return out;
  }

  function mergeGlobal(stored) {
    const defaults = C.DEFAULT_GLOBAL;
    const out = {};
    for (const k in defaults) {
      if (k === 'keybinds') continue;
      out[k] = isObj(stored) && stored[k] !== undefined ? clone(stored[k]) : clone(defaults[k]);
    }
    if (isObj(stored)) {
      for (const k in stored) {
        if (k !== 'keybinds' && !(k in out)) out[k] = clone(stored[k]);
      }
    }
    out.keybinds = mergeKeybinds(isObj(stored) ? stored.keybinds : null);
    return out;
  }

  function normalizeDomains(stored) {
    const out = {};
    if (isObj(stored)) {
      for (const host in stored) {
        if (isObj(stored[host])) out[host] = clone(stored[host]);
      }
    }
    return out;
  }

  async function load() {
    const raw = await storageGet();
    return {
      global: mergeGlobal(raw.global),
      domains: normalizeDomains(raw.domains)
    };
  }

  async function effective(hostname) {
    const data = await load();
    const g = data.global;
    const d = isObj(data.domains[hostname]) ? data.domains[hostname] : {};
    return {
      cursorHide: typeof d.cursorHide === 'boolean' ? d.cursorHide : g.cursorHideDefault,
      autoAlign: typeof d.autoAlign === 'boolean' ? d.autoAlign : g.autoAlignDefault,
      cursorIdleMs: g.cursorIdleMs,
      zoomStep: g.zoomStep,
      moveStepPx: g.moveStepPx,
      lockRate: g.lockRate,
      speedStep: g.speedStep,
      speedCarryOver: g.speedCarryOver,
      keybinds: g.keybinds
    };
  }

  async function setDomain(hostname, patch) {
    const data = await load();
    const domains = data.domains;
    const current = isObj(domains[hostname]) ? domains[hostname] : {};
    domains[hostname] = Object.assign({}, current, isObj(patch) ? patch : {});
    return storageSet({ domains: domains });
  }

  async function setGlobal(patch) {
    const data = await load();
    const next = Object.assign({}, data.global, isObj(patch) ? patch : {});
    if (isObj(patch) && patch.keybinds !== undefined) next.keybinds = clone(patch.keybinds);
    return storageSet({ global: next });
  }

  async function clearDomain(hostname) {
    const data = await load();
    const domains = data.domains;
    delete domains[hostname];
    return storageSet({ domains: domains });
  }

  function hostEntryChanged(change, hostname) {
    try {
      const before = isObj(change.oldValue) ? change.oldValue[hostname] : undefined;
      const after = isObj(change.newValue) ? change.newValue[hostname] : undefined;
      return JSON.stringify(before) !== JSON.stringify(after);
    } catch (e) {
      return true;
    }
  }

  /* hostname is optional: content scripts pass their own host so unrelated
   * per-domain edits don't wake them. Popup/options pass nothing and keep
   * receiving every sync change. */
  function onChange(cb, hostname) {
    if (typeof cb !== 'function') return;
    const host = typeof hostname === 'string' && hostname ? hostname : null;
    try {
      chrome.storage.sync.onChanged.addListener(function (changes) {
        if (!isObj(changes)) return;
        const globalChanged = changes.global !== undefined;
        const domainsChanged = changes.domains !== undefined;
        if (!globalChanged && !domainsChanged) return;
        if (host && !globalChanged && !hostEntryChanged(changes.domains, host)) return;
        try {
          cb();
        } catch (e) {
          /* never throw from listeners */
        }
      });
    } catch (e) {
      /* storage events unavailable */
    }
  }

  VTX.settings = {
    load: load,
    effective: effective,
    setDomain: setDomain,
    setGlobal: setGlobal,
    clearDomain: clearDomain,
    onChange: onChange
  };
})();
