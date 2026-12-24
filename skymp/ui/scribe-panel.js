/**
 * scribe-panel.js — the Archmage writes spell tomes
 *
 * Lists the spells they know with what a tome of each takes. The server
 * (gamemode/spell-tomes-service.js) checks and pays; this only shows it.
 */

(function () {
  'use strict';

  /** No answer from the server for this long: the buttons work again. */
  const ANSWER_MS = 2000;
  const state = { open: false, waiting: null };
  const $ = (id) => document.getElementById(id);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function send(type, data) {
    if (typeof sendUiEvent === 'function') sendUiEvent(type, data || {});
  }

  function write(id) {
    if (state.waiting) return;
    for (const b of $('scribe-panel').querySelectorAll('.sc-row button')) b.disabled = true;
    state.waiting = setTimeout(() => render(state.data), ANSWER_MS);
    send('scribe:write', { id });
  }

  function rowOf(spell, tiers) {
    const row = el('div', 'sc-row');
    const main = el('div', 'sc-spell');
    main.appendChild(el('span', 'sc-name', spell.name));
    main.appendChild(el('span', 'sc-tier', tiers[spell.tier]));
    const cost = el('div', 'sc-cost');
    if (spell.why) cost.appendChild(el('span', 'sc-lack', spell.why));
    else spell.cost.forEach((c, i) => {
      if (i) cost.appendChild(document.createTextNode(', '));
      cost.appendChild(el('span', c.have < c.need ? 'sc-lack' : '', c.name + ' ' + Math.min(c.have, c.need) + '/' + c.need));
    });
    main.appendChild(cost);
    row.appendChild(main);
    const button = el('button', '', 'Write');
    button.type = 'button';
    button.disabled = !spell.ok;
    button.onclick = () => write(spell.id);
    row.appendChild(button);
    return row;
  }

  function render(data) {
    clearTimeout(state.waiting);
    state.waiting = null;
    state.data = data;
    const root = $('scribe-panel');
    const old = root.querySelector('.sc-list');
    const top = old ? old.scrollTop : 0;
    root.textContent = '';
    const shell = el('div', 'sc-shell');
    const head = el('div', 'sc-head');
    head.appendChild(el('div', 'sc-title', 'Write a spell tome'));
    const shut = el('button', '', 'Close');
    shut.type = 'button';
    shut.onclick = close;
    head.appendChild(shut);
    shell.appendChild(head);
    const list = el('div', 'sc-list');
    let school = null;
    for (const spell of data.spells) {
      if (spell.school !== school) { school = spell.school; list.appendChild(el('div', 'sc-school', school)); }
      list.appendChild(rowOf(spell, data.tiers));
    }
    shell.appendChild(list);
    root.appendChild(shell);
    list.scrollTop = top;
  }

  function open(data) {
    if (!data || !Array.isArray(data.spells)) return;
    render(data);
    state.open = true;
    $('scribe-panel').classList.add('open');
    $('scribe-panel').setAttribute('aria-hidden', 'false');
    send('scribe:shown');
  }

  function update(data) {
    if (state.open && data && Array.isArray(data.spells)) render(data);
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    clearTimeout(state.waiting);
    state.waiting = null;
    $('scribe-panel').classList.remove('open');
    $('scribe-panel').setAttribute('aria-hidden', 'true');
    send('scribe:close');
  }

  window.addEventListener('keydown', (event) => { if (state.open && event.key === 'Escape') close(); });
  // Esc and F6 take the keyboard away before the panel sees the key.
  window.addEventListener('skymp5-client:browserUnfocused', close);

  window.ScribePanel = { open, update, close, isOpen: () => state.open };
})();
