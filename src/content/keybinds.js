(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  /* Re-injection: keep the existing instance (see video-finder.js). */
  if (VTX.keybinds) return;

  const C = VTX.constants;

  let getSettings = null;
  let actions = null;
  let started = false;

  function isEditable(target) {
    if (!target) return false;
    try {
      if (target.isContentEditable) return true;
      const tag = target.tagName ? String(target.tagName).toLowerCase() : '';
      return tag === 'input' || tag === 'textarea' || tag === 'select';
    } catch (e) {
      return false;
    }
  }

  function keybinds() {
    let s = null;
    try {
      s = typeof getSettings === 'function' ? getSettings() : null;
    } catch (e) {
      s = null;
    }
    if (s && s.keybinds) return s.keybinds;
    return C.DEFAULT_KEYBINDS;
  }

  function matches(combo, e) {
    return (
      !!combo &&
      combo.code === e.code &&
      !!combo.alt === e.altKey &&
      !!combo.shift === e.shiftKey &&
      !!combo.ctrl === e.ctrlKey &&
      !!combo.meta === e.metaKey
    );
  }

  function onKeyDown(e) {
    try {
      if (!e || e.defaultPrevented) return;
      if (isEditable(e.target)) return;
      const binds = keybinds();
      for (const action in binds) {
        if (!matches(binds[action], e)) continue;
        const fn = actions ? actions[action] : null;
        if (typeof fn !== 'function') return;
        e.preventDefault();
        e.stopImmediatePropagation();
        try {
          fn();
        } catch (err) {
          /* never throw from listeners */
        }
        return;
      }
    } catch (err) {
      /* never throw from listeners */
    }
  }

  function init(settingsGetter, actionMap) {
    if (typeof settingsGetter === 'function') getSettings = settingsGetter;
    if (actionMap) actions = actionMap;
    if (started) return;
    started = true;
    try {
      window.addEventListener('keydown', onKeyDown, true);
    } catch (e) {
      /* ignore */
    }
  }

  function teardown() {
    started = false;
    try {
      window.removeEventListener('keydown', onKeyDown, true);
    } catch (e) {
      /* ignore */
    }
  }

  VTX.keybinds = { init: init, teardown: teardown };
})();
