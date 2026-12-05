/* Small helpers shared by the popup and the settings page. */
(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});

  const ACTIONS = [
    ['moveUp', 'Move up'],
    ['moveDown', 'Move down'],
    ['moveLeft', 'Move left'],
    ['moveRight', 'Move right'],
    ['zoomIn', 'Zoom in'],
    ['zoomOut', 'Zoom out'],
    ['reset', 'Reset framing'],
    ['toggleAutoAlign', 'Toggle auto-align'],
    ['hideCursorNow', 'Hide the cursor now'],
    ['toggleSpeedLock', 'Lock or unlock speed'],
    ['speedUp', 'Speed up'],
    ['speedDown', 'Slow down']
  ];

  const CODE_SYMBOLS = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Equal: '=', Minus: '−',
    Period: '.', Comma: ',', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`',
    Space: 'Space', Escape: 'Esc', Enter: 'Return', Backspace: 'Delete', Tab: 'Tab'
  };

  const isMac = /mac/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '');

  function codeLabel(code) {
    if (!code) return '?';
    if (CODE_SYMBOLS[code]) return CODE_SYMBOLS[code];
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (/^Numpad/.test(code)) return code.slice(6);
    return code;
  }

  function comboLabel(combo) {
    if (!combo || !combo.code) return 'Not set';
    const parts = [];
    if (combo.ctrl) parts.push(isMac ? '⌃' : 'Ctrl');
    if (combo.alt) parts.push(isMac ? '⌥' : 'Alt');
    if (combo.shift) parts.push(isMac ? '⇧' : 'Shift');
    if (combo.meta) parts.push(isMac ? '⌘' : 'Win');
    parts.push(codeLabel(combo.code));
    const keys = parts.join(isMac ? ' ' : '+');
    return combo.hold ? 'Space + ' + keys : keys;
  }

  function sendMessage(message) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(message, function (reply) {
          if (chrome.runtime.lastError) return resolve(null);
          resolve(reply || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const SVG = 'http://www.w3.org/2000/svg';
  const BARS = ['#d5dad3', '#e8c534', '#4cc3c9', '#58bb79', '#b96ab5', '#de6550', '#5f80dd'];

  /** The mark: a screen whose picture has been nudged up and out of its frame. */
  function brandMark(target) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 32 32');
    svg.setAttribute('aria-hidden', 'true');
    function rect(attrs) {
      const node = document.createElementNS(SVG, 'rect');
      for (const key in attrs) node.setAttribute(key, attrs[key]);
      svg.append(node);
    }
    rect({ x: 1.25, y: 9.25, width: 29.5, height: 20.5, rx: 5, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.5 });
    BARS.forEach(function (color, i) {
      rect({ x: 5.5 + i * 3, y: 3, width: 3.05, height: 18, fill: color });
    });
    target.prepend(svg);
  }

  VTX.ui = { ACTIONS, comboLabel, sendMessage, el, brandMark, isMac };
})();
