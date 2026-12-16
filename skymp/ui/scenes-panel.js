/**
 * scenes-panel.js — the scenes menu (F3, gamemode/scene-service.js)
 *
 * Top: the scenes around you, nearest first, with their full text. Below:
 * set a scene where you stand, and the ones you have out. The server sends the
 * whole menu back (`scene:data`) after every action.
 */

(function () {
  'use strict';

  const state = { open: false, data: null, openedAt: 0 };
  const OPEN_KEY_GUARD_MS = 400;

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function button(className, text, onClick) {
    const b = el('button', className, text);
    b.type = 'button';
    b.onclick = onClick;
    return b;
  }

  function send(type, data) { sendUiEvent(type, data || {}); }

  function sceneCard(s) {
    const card = el('div', 'sc-card' + (s.mine ? ' sc-mine' : ''));
    const head = el('div', 'sc-card-head');
    head.appendChild(el('div', 'sc-card-title', s.title));
    const meta = [];
    if (s.distance !== null && s.distance !== undefined) meta.push(s.distance < 100 ? 'here' : `${Math.round(s.distance / 70)} m away`);
    meta.push(`${s.hoursLeft}h left`);
    if (s.author) meta.push(`by ${s.author}`);
    head.appendChild(el('div', 'sc-card-meta', meta.join(' · ')));
    card.appendChild(head);
    card.appendChild(el('div', 'sc-card-body', s.body));
    if (s.canRemove) {
      card.appendChild(button('sc-remove', 'Take down', () => send('scene:remove', { id: s.id })));
    }
    return card;
  }

  function build() {
    const root = $('scenes-panel');
    if (!root || $('sc-shell')) return;
    const shell = el('div', 'sc-shell');
    shell.id = 'sc-shell';
    shell.appendChild(button('sc-close', '×', () => close()));
    shell.appendChild(el('h2', 'sc-title', 'Scenes'));
    const msg = el('div', 'sc-message');
    msg.id = 'sc-message';
    shell.appendChild(msg);

    shell.appendChild(el('h3', 'sc-section', 'Around you'));
    const near = el('div', 'sc-list');
    near.id = 'sc-near';
    shell.appendChild(near);

    shell.appendChild(el('h3', 'sc-section', 'Set a scene here'));
    const form = el('div', 'sc-form');
    const title = el('input', 'sc-input');
    title.id = 'sc-new-title';
    title.placeholder = 'Title (seen over this spot)';
    title.maxLength = 60;
    const body = el('textarea', 'sc-textarea');
    body.id = 'sc-new-body';
    body.placeholder = 'What anyone here would see, hear or smell.';
    body.maxLength = 1000;
    const row = el('div', 'sc-form-row');
    const hoursLabel = el('label', 'sc-hours-label', 'Lasts (hours)');
    const hours = el('input', 'sc-input sc-hours');
    hours.id = 'sc-new-hours';
    hours.type = 'number';
    hours.min = '1';
    hours.max = '72';
    hours.value = '24';
    hoursLabel.appendChild(hours);
    row.appendChild(hoursLabel);
    row.appendChild(button('sc-create', 'Set scene', () => {
      send('scene:create', { title: title.value, body: body.value, hours: Number(hours.value) });
    }));
    form.appendChild(title);
    form.appendChild(body);
    form.appendChild(row);
    shell.appendChild(form);

    shell.appendChild(el('h3', 'sc-section', 'Your scenes'));
    const mine = el('div', 'sc-list');
    mine.id = 'sc-mine';
    shell.appendChild(mine);

    root.appendChild(shell);
  }

  function render() {
    const d = state.data || { near: [], mine: [], limits: {} };
    const near = $('sc-near');
    const mine = $('sc-mine');
    if (!near || !mine) return;
    near.innerHTML = '';
    mine.innerHTML = '';
    if (!d.near || !d.near.length) near.appendChild(el('div', 'sc-empty', 'Nothing set around you.'));
    else d.near.forEach((s) => near.appendChild(sceneCard(s)));
    if (!d.mine || !d.mine.length) mine.appendChild(el('div', 'sc-empty', `You have no scenes out (up to ${d.limits && d.limits.maxPerCharacter || 3}).`));
    else d.mine.forEach((s) => mine.appendChild(sceneCard(s)));
    const msg = $('sc-message');
    if (msg) msg.textContent = d.message || '';
    if (d.message && /^Scene set/.test(d.message)) {
      const t = $('sc-new-title');
      const b = $('sc-new-body');
      if (t) t.value = '';
      if (b) b.value = '';
    }
  }

  function open() {
    build();
    state.open = true;
    state.openedAt = Date.now();
    const root = $('scenes-panel');
    root.classList.add('open');
    root.setAttribute('aria-hidden', 'false');
    render();
    send('scene:list');
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    const root = $('scenes-panel');
    if (root) {
      root.classList.remove('open');
      root.setAttribute('aria-hidden', 'true');
    }
    send('scene:close');
  }

  function update(data) {
    state.data = typeof normalizePayload === 'function' ? normalizePayload(data) : data;
    if (state.open) render();
  }

  function keyCode() {
    const binds = typeof window.getKeybinds === 'function' ? window.getKeybinds() : null;
    return binds && Object.prototype.hasOwnProperty.call(binds, 'scenes.open') ? binds['scenes.open'] : 61;
  }

  window.addEventListener('keydown', (event) => {
    if (!state.open || event.repeat || Date.now() - state.openedAt < OPEN_KEY_GUARD_MS) return;
    if (event.key === 'Escape') { close(); return; }
    const t = event.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const KB = window.OathboundKeybinds;
    if (KB && KB.scanCodeFromDomCode(event.code) === keyCode()) { event.preventDefault(); close(); }
  });

  document.addEventListener('DOMContentLoaded', build);

  window.ScenesPanel = { open, close, update, isOpen: () => state.open };
})();
