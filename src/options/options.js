(function () {
  'use strict';

  const VTX = globalThis.VTX;
  const { ACTIONS, comboLabel, sendMessage, el, brandMark } = VTX.ui;
  const $ = id => document.getElementById(id);

  const SLIDERS = {
    zoomStep: { read: v => v / 100, show: v => Math.round(v * 100), label: v => Math.round(v * 100) + '%' },
    moveStepPx: { read: v => v, show: v => v, label: v => v + ' px' },
    cursorIdleMs: { read: v => v, show: v => v, label: v => v / 1000 + ' s' },
    lockRate: { read: v => v / 100, show: v => Math.round(v * 100), label: v => +v.toFixed(2) + '×' },
    speedStep: { read: v => v / 100, show: v => Math.round(v * 100), label: v => +v.toFixed(2) + '×' }
  };
  const SWITCHES = ['cursorHideDefault', 'autoAlignDefault', 'speedCarryOver'];
  const MODIFIERS = new Set(['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock']);

  const state = { global: null, domains: {}, sites: {} };
  let recording = null; // { action, button, space }
  let eatSpaceUp = false; // Space was part of a recorded shortcut: keep its release off the button
  let writing = 0;
  let toastTimer = null;

  function flash(text) {
    const toast = $('toast');
    toast.textContent = text || 'Saved';
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 1400);
  }

  async function saveGlobal(patch) {
    writing++;
    const saved = await VTX.settings.setGlobal(patch);
    writing--;
    if (saved === false) {
      flash('Couldn\'t save. Try again.');
      await load();
      return;
    }
    Object.assign(state.global, patch);
    flash();
  }

  // --------------------------------------------------------------- defaults --

  function renderDefaults() {
    for (const id of SWITCHES) $(id).checked = !!state.global[id];
    for (const id in SLIDERS) {
      if (document.activeElement !== $(id)) $(id).value = SLIDERS[id].show(state.global[id]);
      paintSlider(id, state.global[id]);
    }
  }

  function paintSlider(id, value) {
    const input = $(id);
    input.style.setProperty('--fill', 100 * (input.value - input.min) / (input.max - input.min) + '%');
    input.nextElementSibling.textContent = SLIDERS[id].label(value);
    input.setAttribute('aria-valuetext', SLIDERS[id].label(value));
  }

  function wireDefaults() {
    for (const id of SWITCHES) $(id).addEventListener('change', () => saveGlobal({ [id]: $(id).checked }));
    for (const id in SLIDERS) {
      const read = () => SLIDERS[id].read(Number($(id).value));
      $(id).addEventListener('input', () => paintSlider(id, read()));
      $(id).addEventListener('change', () => saveGlobal({ [id]: read() }));
    }
  }

  // -------------------------------------------------------------- shortcuts --

  function sameCombo(a, b) {
    return a.code === b.code && !!a.alt === !!b.alt && !!a.shift === !!b.shift && !!a.ctrl === !!b.ctrl &&
      !!a.meta === !!b.meta && !!a.hold === !!b.hold;
  }

  function keyError(text) {
    $('keyError').textContent = text;
    $('keyError').hidden = !text;
  }

  function stopRecording() {
    if (!recording) return;
    recording.button.classList.remove('recording');
    recording.button.textContent = comboLabel(state.global.keybinds[recording.action]);
    recording = null;
  }

  function renderKeybinds() {
    if (recording) return; // don't yank the row out from under the user
    const list = $('keybinds');
    list.textContent = '';
    for (const [action, name] of ACTIONS) {
      const row = el('div', 'key');
      const button = el('button', '', comboLabel(state.global.keybinds[action]));
      button.type = 'button';
      button.setAttribute('aria-label', name + ', change shortcut');
      button.addEventListener('click', function () {
        const again = recording && recording.action === action;
        stopRecording();
        if (again) return;
        keyError('');
        recording = { action, button };
        button.classList.add('recording');
        button.textContent = 'Press keys';
      });
      button.addEventListener('blur', function () {
        if (recording && recording.button === button) stopRecording();
      });
      row.append(el('span', '', name), button);
      list.append(row);
    }
  }

  function comboFrom(e, code, hold) {
    return { code, alt: e.altKey, shift: e.shiftKey, ctrl: e.ctrlKey, meta: e.metaKey, hold };
  }

  /* Space waits like a modifier: another key while it is down records a hold
   * shortcut, and letting go of it alone records plain Space. */
  function onKeydown(e) {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.code === 'Escape') return stopRecording();
    if (MODIFIERS.has(e.code)) return; // bare modifier: keep waiting
    if (e.code === 'Space') {
      recording.space = true;
      return;
    }
    commit(comboFrom(e, e.code, !!recording.space));
  }

  function onKeyup(e) {
    if (e.code !== 'Space' || (!recording && !eatSpaceUp)) return;
    e.preventDefault();
    e.stopPropagation();
    eatSpaceUp = false;
    if (recording && recording.space) commit(comboFrom(e, 'Space', false));
  }

  function commit(combo) {
    const { action, space } = recording;
    if (space && combo.code !== 'Space') eatSpaceUp = true;
    const taken = ACTIONS.find(([other]) => other !== action && sameCombo(state.global.keybinds[other], combo));
    if (taken) {
      keyError(comboLabel(combo) + ' is already used for "' + taken[1] + '".');
      stopRecording();
      return;
    }
    const keybinds = { ...state.global.keybinds, [action]: combo };
    state.global.keybinds = keybinds;
    stopRecording();
    saveGlobal({ keybinds });
  }

  function wireKeybinds() {
    window.addEventListener('keydown', onKeydown, true);
    window.addEventListener('keyup', onKeyup, true);
    $('resetKeys').addEventListener('click', function () {
      stopRecording();
      keyError('');
      const keybinds = structuredClone(VTX.constants.DEFAULT_KEYBINDS);
      state.global.keybinds = keybinds;
      renderKeybinds();
      saveGlobal({ keybinds });
    });
  }

  // ------------------------------------------------------------------ lists --

  function item(name, title, tags, button) {
    const row = el('div', 'item');
    const label = el('span', 'name', name);
    label.title = title;
    row.append(label, ...tags, button);
    return row;
  }

  function removeButton(text, name, run) {
    const button = el('button', 'btn danger', text);
    button.type = 'button';
    button.setAttribute('aria-label', text + ' ' + name);
    button.addEventListener('click', async function () {
      button.disabled = true;
      await run(button);
      button.disabled = false;
    });
    return button;
  }

  function fill(id, rows, emptyText) {
    const list = $(id);
    list.textContent = '';
    if (rows.length) list.append(...rows);
    else list.append(el('p', 'none', emptyText));
  }

  function siteHost(pattern) {
    return (state.sites[pattern] && state.sites[pattern].host) || VTX.sites.hostOf(pattern);
  }

  async function removeSite(pattern, button) {
    const reply = await sendMessage({ type: 'VTX_DISABLE_SITE', pattern });
    if (reply && reply.ok) {
      flash();
      await loadSites();
    } else if (reply && reply.reason === 'locked') {
      button.textContent = 'Locked with your limits';
    } else {
      button.textContent = 'Try again';
    }
  }

  async function loadSites() {
    const reply = await sendMessage({ type: 'VTX_LIST_SITES' });
    state.sites = (reply && reply.sites) || {};
    const patterns = Object.keys(state.sites).sort((a, b) => siteHost(a).localeCompare(siteHost(b)));
    fill('siteList', patterns.map(function (pattern) {
      const entry = state.sites[pattern];
      const tags = [];
      if (entry.required) tags.push(el('span', 'tag', 'Built in'));
      else if (entry.scope === 'domain') tags.push(el('span', 'tag', 'Whole domain'));
      return item(siteHost(pattern), pattern, tags,
        removeButton('Turn off', siteHost(pattern), button => removeSite(pattern, button)));
    }), 'VideoTune is off everywhere. Open a page with a video and turn it on from the popup.');
  }

  function overrideTag(label, value) {
    return el('span', value ? 'tag on' : 'tag', label + (value ? ' on' : ' off'));
  }

  function renderDomains() {
    const hosts = Object.keys(state.domains).sort();
    fill('domains', hosts.map(function (host) {
      const entry = state.domains[host];
      const tags = [];
      if (typeof entry.autoAlign === 'boolean') tags.push(overrideTag('Align', entry.autoAlign));
      if (typeof entry.cursorHide === 'boolean') tags.push(overrideTag('Hide cursor', entry.cursorHide));
      return item(host, host, tags, removeButton('Use defaults', host, async function () {
        writing++;
        await VTX.settings.clearDomain(host);
        writing--;
        delete state.domains[host];
        renderDomains();
        flash();
      }));
    }), 'Every site uses the defaults.');
  }

  async function loadDisplays() {
    await VTX.displays.ensure();
    const list = await VTX.displays.list();
    const current = VTX.displays.current();
    fill('displayList', list.map(function (d) {
      const tags = [];
      if (current && d.id === current.id) tags.push(el('span', 'tag on', 'This display'));
      tags.push(el('span', 'tag', (d.pxWidth || '?') + ' × ' + (d.pxHeight || '?') + ' px at ' + (d.dpr || '?') + '×'));
      tags.push(el('span', 'tag', d.topInset > 0 ? d.topInset + ' px top inset' : 'No top inset'));
      return item(VTX.displays.sizeLabel(d), d.id, tags, removeButton('Remove', 'display ' + VTX.displays.sizeLabel(d), async function () {
        await VTX.displays.remove(d.id);
        await loadDisplays();
        flash();
      }));
    }), 'No displays saved yet. Open the popup on a video page to add this one.');
  }

  // ------------------------------------------------------------------- page --

  function wireNav() {
    const links = Array.from(document.querySelectorAll('.side nav a'));
    const sections = links.map(a => document.querySelector(a.getAttribute('href')));
    function mark() {
      let index = 0;
      sections.forEach(function (section, i) {
        if (section.getBoundingClientRect().top < innerHeight * 0.35) index = i;
      });
      if (scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 4) index = sections.length - 1;
      links.forEach((a, i) => i === index ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current'));
    }
    addEventListener('scroll', mark, { passive: true });
    addEventListener('resize', mark);
    mark();
  }

  async function load() {
    const data = await VTX.settings.load();
    state.global = data.global;
    state.domains = data.domains || {};
    renderDefaults();
    renderKeybinds();
    renderDomains();
  }

  function start() {
    brandMark($('brand'));
    wireNav();
    VTX.watchTime.start(flash);
    VTX.updates.start();
    wireDefaults();
    wireKeybinds();
    load();
    loadSites();
    loadDisplays();
    $('recalcDisplay').addEventListener('click', async function () {
      $('recalcDisplay').disabled = true;
      await VTX.displays.recalculate();
      await loadDisplays();
      $('recalcDisplay').disabled = false;
      flash();
    });
    chrome.storage.local.onChanged.addListener(function (changes) {
      if (changes.sites) loadSites();
      if (changes.displays) loadDisplays();
    });
    VTX.settings.onChange(function () {
      if (!writing) load();
    });
  }

  start();
})();
