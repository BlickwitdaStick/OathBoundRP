/**
 * character-select.js
 *
 * The character select screen shown after Connect
 * (gamemode/character-select-service.js): the account's characters with
 * name, level and where they last were, Play on each, and a new character
 * while a slot is free. It covers the game until a character is picked.
 *
 * Server -> page via `browserModal`: `charselect:open`, `charselect:error`,
 * `charselect:close`. Page -> server: `charselect:play`, `charselect:create`,
 * `charselect:leave`. The server re-checks everything (slots, ownership,
 * names); this file decides nothing.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CharacterSelect = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const NAME_PART = /^[A-Za-z][A-Za-z'-]{0,31}$/;

  /** "Using 2 of 3 character slots" */
  function slotsLabel(used, total) {
    const u = Math.max(0, Number(used) || 0);
    const t = Math.max(0, Number(total) || 0);
    return `Using ${u} of ${t} character slot${t === 1 ? '' : 's'}`;
  }

  /** Race badge text: "Nord" -> "NORD", "Dark Elf" -> "DUNMER". */
  const RACE_BADGES = {
    'Dark Elf': 'Dunmer', 'High Elf': 'Altmer', 'Wood Elf': 'Bosmer', 'Orc': 'Orsimer'
  };
  function raceBadge(race) {
    if (!race) return '';
    return String(RACE_BADGES[race] || race).toUpperCase();
  }

  /** Same rule as the server's /rpname: two parts, letters with ' and -. */
  function checkName(first, last) {
    const a = String(first || '').trim();
    const b = String(last || '').trim();
    if (!a || !b) return 'Give a first and a last name.';
    if (!NAME_PART.test(a) || !NAME_PART.test(b)) return 'Names use letters, \' and - only (up to 32 each).';
    return null;
  }

  const state = { open: false, busy: false, creating: false, data: null };

  function doc() {
    return typeof document !== 'undefined' ? document : null;
  }

  function $(id) {
    const d = doc();
    return d ? d.getElementById(id) : null;
  }

  function el(tag, className, text) {
    const node = doc().createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  // Where actions go: the game server (after Connect), or the main-menu
  // select (main-menu-select.js), which talks to the panel before Connect.
  let transport = null;
  function setTransport(fn) {
    transport = typeof fn === 'function' ? fn : null;
  }

  function send(type, data) {
    if (transport) return transport(type, data || {});
    if (typeof window === 'undefined' || !window.skyrimPlatform || typeof window.skyrimPlatform.sendMessage !== 'function') return;
    window.skyrimPlatform.sendMessage({ type, data: data || {} });
  }

  function setBusy(busy, message) {
    state.busy = busy;
    const root = $('charselect');
    if (root) root.classList.toggle('cs-busy', busy);
    const status = $('cs-status');
    if (status) {
      status.textContent = busy ? (message || 'Entering Skyrim...') : '';
      status.classList.remove('cs-error');
    }
  }

  function showError(message) {
    setBusy(false);
    const status = $('cs-status');
    if (!status) return;
    status.textContent = message || '';
    status.classList.add('cs-error');
  }

  function renderRow(c) {
    const row = el('div', 'cs-row' + (c.pending ? ' cs-pending' : ''));

    const emblem = el('div', 'cs-emblem');
    emblem.appendChild(el('span', 'cs-emblem-mark', (c.name || '?').charAt(0).toUpperCase()));
    if (c.race) emblem.appendChild(el('span', 'cs-race', raceBadge(c.race)));
    if (c.sex) emblem.appendChild(el('span', 'cs-sex', c.sex));
    row.appendChild(emblem);

    const who = el('div', 'cs-who');
    const name = el('div', 'cs-name', c.name);
    name.title = c.name;
    who.appendChild(name);
    who.appendChild(el('div', 'cs-level', `Level ${c.level || 1}`));
    row.appendChild(who);

    const where = el('div', 'cs-where');
    const place = el('div', 'cs-place', c.place || 'Tamriel');
    place.title = c.place || '';
    where.appendChild(place);
    row.appendChild(where);

    if (c.pending) {
      row.appendChild(el('div', 'cs-await', 'Awaiting approval'));
    } else {
      const play = el('button', 'cs-btn cs-play', 'Play');
      play.type = 'button';
      play.onclick = () => {
        if (state.busy) return;
        setBusy(true, `Entering Skyrim as ${c.name}...`);
        send('charselect:play', { characterId: c.id });
      };
      row.appendChild(play);
    }
    return row;
  }

  function renderCreate() {
    const box = el('div', 'cs-row cs-new');
    if (!state.creating) {
      const add = el('button', 'cs-btn cs-add', '+  Create a new character');
      add.type = 'button';
      add.onclick = () => {
        if (state.busy) return;
        state.creating = true;
        render();
        const first = $('cs-first');
        if (first) first.focus();
      };
      box.appendChild(add);
      return box;
    }
    const form = el('form', 'cs-form');
    form.id = 'cs-create-form';
    const first = el('input', 'cs-input');
    first.id = 'cs-first';
    first.placeholder = 'First name';
    first.maxLength = 32;
    first.autocomplete = 'off';
    const last = el('input', 'cs-input');
    last.id = 'cs-last';
    last.placeholder = 'Last name';
    last.maxLength = 32;
    last.autocomplete = 'off';
    const ok = el('button', 'cs-btn cs-play', 'Create');
    ok.type = 'submit';
    const cancel = el('button', 'cs-btn cs-ghost', 'Cancel');
    cancel.type = 'button';
    cancel.onclick = () => { state.creating = false; render(); };
    form.appendChild(first);
    form.appendChild(last);
    form.appendChild(ok);
    form.appendChild(cancel);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (state.busy) return;
      const error = checkName(first.value, last.value);
      if (error) return showError(error);
      setBusy(true, 'Creating your character...');
      send('charselect:create', { firstName: first.value.trim(), lastName: last.value.trim() });
    });
    box.appendChild(form);
    box.appendChild(el('div', 'cs-hint', 'You will shape their look in the race menu next.'));
    return box;
  }

  function render() {
    const data = state.data || { characters: [], used: 0, total: 0, canCreate: false };
    const slots = $('cs-slots');
    if (slots) slots.textContent = slotsLabel(data.used, data.total);
    const list = $('cs-list');
    if (!list) return;
    list.textContent = '';
    for (const c of data.characters || []) list.appendChild(renderRow(c));
    if (data.canCreate) list.appendChild(renderCreate());
    else if (!(data.characters || []).length) list.appendChild(el('div', 'cs-empty', 'No characters yet.'));
  }

  function open(payload, options) {
    state.data = payload && typeof payload === 'object' ? payload : {};
    const leaveButton = $('cs-leave');
    if (leaveButton) leaveButton.textContent = (options && options.leaveLabel) || 'Disconnect';
    state.creating = false;
    state.open = true;
    setBusy(false);
    render();
    const root = $('charselect');
    if (root) {
      root.classList.add('open');
      root.setAttribute('aria-hidden', 'false');
    }
    if (doc() && doc().body) doc().body.classList.add('charselect-open');
    // Tells the server the screen is up; without this it puts the player in
    // the world after a while (an older game UI never draws the screen).
    send('charselect:shown');
  }

  function close() {
    state.open = false;
    state.creating = false;
    setBusy(false);
    const root = $('charselect');
    if (root) {
      root.classList.remove('open');
      root.setAttribute('aria-hidden', 'true');
    }
    if (doc() && doc().body) doc().body.classList.remove('charselect-open');
  }

  function error(payload) {
    showError(payload && payload.message ? payload.message : 'Something went wrong.');
  }

  function isOpen() {
    return state.open;
  }

  if (doc()) {
    doc().addEventListener('DOMContentLoaded', () => {
      const leave = $('cs-leave');
      if (leave) leave.onclick = () => {
        if (state.busy) return;
        setBusy(true, 'Disconnecting...');
        send('charselect:leave', {});
      };
    });
  }

  return { open, close, error, isOpen, setTransport, slotsLabel, raceBadge, checkName };
});
