/* In-page UI for YouTube limits: the blocking card, the countdown pill and the
 * heads-up message. Rendering only; youtube-limits.js decides what to show. */
(function () {
  'use strict';

  const VTX = (globalThis.VTX = globalThis.VTX || {});
  if (VTX.limitOverlay) return;

  const BARS = ['#d5dad3', '#e8c534', '#4cc3c9', '#58bb79', '#b35fae', '#dc5a43', '#4468c9'];

  const CARD_CSS = `
    :host { all: initial; }
    dialog { box-sizing:border-box; width:min(420px, calc(100vw - 32px)); margin:auto; padding:0; overflow:hidden;
      border:1px solid #2c555b; border-radius:20px; background:#12292d; color:#eff6f1;
      box-shadow:0 24px 80px rgba(3,14,16,.6); font:15px/1.5 system-ui,sans-serif; text-align:left;
      animation:rise 260ms cubic-bezier(.16,1,.3,1); }
    dialog::backdrop { background:rgba(6,20,23,.82); backdrop-filter:blur(14px); animation:fade 260ms ease-out; }
    @keyframes rise { from { transform:translateY(14px) scale(.985); } }
    @keyframes fade { from { opacity:0; } }
    .art { display:flex; height:8px; }
    .art i { flex:1; }
    .body { padding:26px 28px 24px; }
    h2 { margin:0; font:650 23px/1.25 system-ui,sans-serif; letter-spacing:-.01em; text-wrap:balance; }
    p { margin:8px 0 0; color:#b4cccb; text-wrap:pretty; }
    .meter { margin:18px 0 0; }
    .meter b { display:block; height:8px; border-radius:4px; background:#2a4a4f; overflow:hidden; }
    .meter b i { display:block; height:100%; border-radius:4px; background:#f2c230; }
    .meter.over b i { background:#ff7a66; }
    .meter span { display:block; margin-top:7px; font-size:13px; color:#b4cccb; font-variant-numeric:tabular-nums; }
    .actions { display:flex; flex-wrap:wrap; gap:10px; margin-top:22px; }
    button, a { box-sizing:border-box; font:600 14px/20px system-ui,sans-serif; padding:10px 16px; border-radius:11px;
      border:1px solid #3a666c; background:transparent; color:#eff6f1; text-decoration:none; cursor:pointer;
      font-variant-numeric:tabular-nums; transition:background-color 140ms ease, border-color 140ms ease; }
    button:hover, a:hover { background:#1d4046; border-color:#5d8d93; }
    .primary { background:#f2c230; border-color:#f2c230; color:#1b1a08; }
    .primary:hover { background:#ffd552; border-color:#ffd552; }
    button:disabled { cursor:default; color:#9db8b8; border-style:dashed; background:transparent; }
    :focus-visible { outline:2px solid #fff; outline-offset:2px; }
    [hidden] { display:none !important; }
    @media (prefers-reduced-motion: reduce) { dialog, dialog::backdrop { animation:none; } }
  `;

  const PLAYER_CSS = `
    :host { all: initial; }
    .stack { position:absolute; inset:14px 14px auto auto; z-index:2000; display:flex; flex-direction:column;
      align-items:flex-end; gap:8px; pointer-events:none; font:600 13px/1.35 system-ui,sans-serif; }
    .pill, .toast { box-sizing:border-box; background:rgba(13,32,36,.86); color:#eff6f1;
      border:1px solid rgba(140,190,193,.28); font-variant-numeric:tabular-nums; }
    .pill { display:flex; align-items:center; gap:8px; padding:6px 12px 6px 10px; border-radius:999px; }
    .stack:has(.toast:not([hidden])) .pill { display:none; }
    .pill::before { content:""; width:8px; height:8px; border-radius:50%; background:#f2c230; }
    .pill.low::before { background:#ff7a66; }
    .toast { max-width:min(300px, 70vw); padding:12px 16px; border-radius:14px; font-size:14px;
      animation:drop 240ms cubic-bezier(.16,1,.3,1); }
    .toast small { display:block; font:400 13px/1.4 system-ui,sans-serif; color:#b4cccb; }
    @keyframes drop { from { transform:translateY(-8px); } }
    [hidden] { display:none !important; }
    @media (prefers-reduced-motion: reduce) { .toast { animation:none; } }
  `;

  function sheet(css) {
    const s = new CSSStyleSheet();
    s.replaceSync(css);
    return s;
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // ------------------------------------------------------------------- card --

  let card = null;

  function closeCard() {
    if (!card) return;
    clearInterval(card.waitTimer);
    card.placement.disconnect();
    card.dialog.close();
    card.host.remove();
    card = null;
  }

  function openCard(onCancel, onDetached) {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.adoptedStyleSheets = [sheet(CARD_CSS)];
    const dialog = document.createElement('dialog');
    const art = make('div', 'art');
    for (const color of BARS) {
      const bar = document.createElement('i');
      bar.style.background = color;
      art.append(bar);
    }
    const body = make('div', 'body');
    const title = make('h2');
    const detail = make('p');
    const meter = make('div', 'meter');
    const track = document.createElement('b');
    const fill = document.createElement('i');
    const label = document.createElement('span');
    const actions = make('div', 'actions');
    title.id = 'title';
    detail.id = 'detail';
    dialog.setAttribute('aria-labelledby', 'title');
    dialog.setAttribute('aria-describedby', 'detail');
    track.append(fill);
    meter.append(track, label);
    body.append(title, detail, meter, actions);
    dialog.append(art, body);
    dialog.addEventListener('cancel', function (e) { e.preventDefault(); onCancel(); });
    shadow.append(dialog);
    document.documentElement.append(host);
    // YouTube can replace page elements during navigation. Only watch the
    // host's immediate parent, and only for the lifetime of the card.
    const placement = new MutationObserver(function () {
      if (card && !host.isConnected) onDetached();
    });
    placement.observe(document.documentElement, { childList: true });
    card = { host, dialog, title, detail, meter, fill, label, actions, placement, key: null, waitTimer: null };
  }

  /** Links open directly. A button with a wait makes the viewer sit it out first. */
  function addAction(action) {
    const node = make(action.href ? 'a' : 'button', action.primary ? 'primary' : '', action.label);
    if (action.href) {
      node.href = action.href;
      card.actions.append(node);
      return;
    }
    node.type = 'button';
    let ready = !action.wait;
    node.addEventListener('click', function () {
      if (ready) {
        action.run();
        return;
      }
      const until = Date.now() + action.wait * 1000;
      const owner = card;
      node.disabled = true;
      function tick() {
        if (card !== owner) return;
        const seconds = Math.ceil((until - Date.now()) / 1000);
        if (seconds > 0) {
          node.textContent = 'Wait ' + seconds + ' s';
          return;
        }
        clearInterval(owner.waitTimer);
        ready = true;
        node.disabled = false;
        node.textContent = action.label;
        node.focus();
      }
      clearInterval(card.waitTimer);
      card.waitTimer = setInterval(tick, 250);
      tick();
    });
    card.actions.append(node);
  }

  /* spec: { key, title, detail, used, limit, label, actions, cancel, detached }.
   * The key changes whenever the actions do; otherwise only text updates. */
  function showCard(spec) {
    if (card && !card.host.isConnected) closeCard();
    if (!card) openCard(function () { if (card && card.cancel) card.cancel(); }, function () { if (card.detached) card.detached(); });
    card.cancel = spec.cancel;
    card.detached = spec.detached;
    card.title.textContent = spec.title;
    card.detail.textContent = spec.detail;
    card.meter.hidden = !spec.label;
    if (spec.label) {
      card.label.textContent = spec.label;
      card.fill.style.width = (spec.limit > 0 ? Math.min(100, 100 * spec.used / spec.limit) : 100) + '%';
      card.meter.className = spec.used > spec.limit ? 'meter over' : 'meter';
    }
    if (card.key !== spec.key) {
      clearInterval(card.waitTimer);
      card.key = spec.key;
      card.actions.textContent = '';
      for (const action of spec.actions) addAction(action);
    }
    if (!card.dialog.open) card.dialog.showModal();
  }

  /** Restack the native dialog above a player that just entered fullscreen. */
  function restack() {
    if (card) card.dialog.close();
  }

  // ----------------------------------------------------------------- player --

  let player = null;
  let toastTimer = null;

  function playerHost(video) {
    const parent = (video.closest && video.closest('.html5-video-player')) || video.parentElement;
    if (!parent) return null;
    if (player && player.parent === parent && player.host.isConnected) return player;
    removePlayer();
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.adoptedStyleSheets = [sheet(PLAYER_CSS)];
    const stack = make('div', 'stack');
    const pill = make('div', 'pill');
    const toast = make('div', 'toast');
    toast.setAttribute('role', 'status');
    pill.hidden = true;
    toast.hidden = true;
    stack.append(pill, toast);
    shadow.append(stack);
    parent.append(host);
    player = { parent, host, pill, toast };
    return player;
  }

  function removePlayer() {
    clearTimeout(toastTimer);
    toastTimer = null;
    if (player) player.host.remove();
    player = null;
  }

  function showPill(video, text, low) {
    const p = playerHost(video);
    if (!p) return;
    p.pill.hidden = false;
    p.pill.className = low ? 'pill low' : 'pill';
    p.pill.textContent = text;
  }

  function hidePill() {
    if (!player) return;
    player.pill.hidden = true;
    if (player.toast.hidden) removePlayer();
  }

  function showToast(video, title, detail) {
    const p = playerHost(video);
    if (!p) return;
    p.toast.hidden = true;
    p.toast.textContent = title;
    if (detail) p.toast.append(make('small', '', detail));
    p.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastTimer = null;
      if (!player) return;
      player.toast.hidden = true;
      if (player.pill.hidden) removePlayer();
    }, 7000);
  }

  VTX.limitOverlay = {
    showCard, closeCard, restack, showPill, hidePill, showToast, removePlayer,
    get cardOpen() { return Boolean(card && card.host.isConnected); },
    get hasCard() { return Boolean(card); }
  };
})();
