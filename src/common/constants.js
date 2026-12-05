(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  function combo(code, mods) {
    mods = mods || {};
    return {
      code: code,
      alt: !!mods.alt,
      shift: !!mods.shift,
      ctrl: !!mods.ctrl,
      meta: !!mods.meta,
      hold: !!mods.hold
    };
  }

  const DEFAULT_KEYBINDS = {
    moveUp: combo('ArrowUp', { alt: true }),
    moveDown: combo('ArrowDown', { alt: true }),
    moveLeft: combo('ArrowLeft', { alt: true }),
    moveRight: combo('ArrowRight', { alt: true }),
    zoomIn: combo('Equal', { alt: true }),
    zoomOut: combo('Minus', { alt: true }),
    reset: combo('Digit0', { alt: true }),
    toggleAutoAlign: combo('KeyT', { alt: true }),
    hideCursorNow: combo('KeyH', { alt: true }),
    /* hold: only while Space, or the mouse on the video, is held down. */
    toggleSpeedLock: combo('KeyB', { hold: true }),
    speedUp: combo('Period', { alt: true }),
    speedDown: combo('Comma', { alt: true })
  };

  const DEFAULT_GLOBAL = {
    cursorHideDefault: true,
    autoAlignDefault: false,
    cursorIdleMs: 2000,
    zoomStep: 0.1,
    moveStepPx: 25,
    lockRate: 2,
    speedStep: 0.1,
    speedCarryOver: true,
    keybinds: DEFAULT_KEYBINDS
  };

  VTX.constants = {
    DEFAULT_GLOBAL: DEFAULT_GLOBAL,
    DEFAULT_KEYBINDS: DEFAULT_KEYBINDS,
    ZOOM_MIN: 0.2,
    ZOOM_MAX: 8
  };
})();
