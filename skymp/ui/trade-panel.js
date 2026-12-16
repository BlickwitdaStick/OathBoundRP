/**
 * trade-panel.js
 *
 * The trade menu between two players (`gamemode/trade-service.js`). Your
 * offer on the left, theirs on the right, your pack underneath: click an item
 * to offer one more, "All" to offer the whole stack, set gold in the gold
 * field. Then Lock offer, and Accept once both sides are locked.
 *
 * This file decides nothing: every button goes to the server as a `trade:*`
 * event and the server sends back the whole state.
 *
 * Server → CEF: `trade:open` / `trade:update` / `trade:close` via
 * `browserModal`. `sendUiEvent` and `normalizePayload` are globals from
 * index.html, which loads before this file.
 */

(function () {
  'use strict';

  const state = { open: false, data: null, inventory: [], goldOnHand: 0, filter: '' };

  const TYPE_LABELS = {
    WEAP: 'WPN', ARMO: 'ARM', MISC: 'MISC', ALCH: 'POT', AMMO: 'AMMO', BOOK: 'BOOK',
    INGR: 'INGR', KEYM: 'KEY', SLGM: 'GEM', SCRL: 'SCRL', LIGH: 'LIGHT'
  };

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function button(className, text, onClick, disabled) {
    const b = el('button', className, text);
    b.type = 'button';
    b.disabled = Boolean(disabled);
    b.onclick = onClick;
    return b;
  }

  function send(type, data) {
    sendUiEvent(type, data || {});
  }

  // ── Building the menu ──────────────────────────────────────────────────────

  function build() {
    const root = $('trade-panel');
    if (!root || $('tp-shell')) return;
    root.innerHTML = '';

    const shell = el('div', 'tp-shell');
    shell.id = 'tp-shell';

    const close = button('tp-close', '×', () => cancel());
    close.setAttribute('aria-label', 'Cancel the trade');
    shell.appendChild(close);

    const head = el('div', 'tp-head');
    head.appendChild(el('div', 'tp-eyebrow', 'Trade'));
    const title = el('div', 'tp-title', '—');
    title.id = 'tp-title';
    head.appendChild(title);
    shell.appendChild(head);

    const table = el('div', 'tp-table');
    table.appendChild(side('you'));
    table.appendChild(el('div', 'tp-scales', '⚖'));
    table.appendChild(side('them'));
    shell.appendChild(table);

    const pack = el('div', 'tp-pack');
    const packHead = el('div', 'tp-pack-head');
    packHead.appendChild(el('div', 'tp-section-title', 'Your pack'));
    const search = el('input', 'tp-search');
    search.id = 'tp-search';
    search.type = 'text';
    search.placeholder = 'Search';
    search.setAttribute('aria-label', 'Search your pack');
    search.addEventListener('input', () => {
      state.filter = String(search.value || '').trim().toLowerCase();
      renderPack();
    });
    packHead.appendChild(search);
    const refresh = button('tp-mini', '↻', () => send('trade:refresh'));
    refresh.title = 'Read your pack again';
    packHead.appendChild(refresh);
    pack.appendChild(packHead);
    const list = el('div', 'tp-pack-list');
    list.id = 'tp-pack-list';
    pack.appendChild(list);
    shell.appendChild(pack);

    const foot = el('div', 'tp-foot');
    const hint = el('div', 'tp-hint', '');
    hint.id = 'tp-hint';
    foot.appendChild(hint);
    const cancelBtn = button('tp-btn tp-quiet', 'Cancel', () => cancel());
    cancelBtn.id = 'tp-cancel';
    foot.appendChild(cancelBtn);
    const lockBtn = button('tp-btn', 'Lock offer', () => toggleLock());
    lockBtn.id = 'tp-lock';
    foot.appendChild(lockBtn);
    const acceptBtn = button('tp-btn tp-go', 'Accept', () => send('trade:confirm'));
    acceptBtn.id = 'tp-accept';
    foot.appendChild(acceptBtn);
    shell.appendChild(foot);

    root.appendChild(shell);
  }

  function side(who) {
    const box = el('div', 'tp-side');
    box.id = `tp-side-${who}`;
    const head = el('div', 'tp-side-head');
    const name = el('div', 'tp-side-name', who === 'you' ? 'Your offer' : 'Their offer');
    name.id = `tp-name-${who}`;
    head.appendChild(name);
    const chip = el('span', 'tp-chip', 'Open');
    chip.id = `tp-chip-${who}`;
    head.appendChild(chip);
    box.appendChild(head);

    const offer = el('div', 'tp-offer');
    offer.id = `tp-offer-${who}`;
    box.appendChild(offer);

    const gold = el('div', 'tp-gold-line');
    gold.appendChild(el('span', 'tp-coin', '◉'));
    gold.appendChild(el('span', '', 'Gold'));
    if (who === 'you') {
      const have = el('span', 'tp-gold-have', '');
      have.id = 'tp-gold-have';
      gold.appendChild(have);
      const input = el('input', 'tp-gold-input');
      input.id = 'tp-gold-input';
      input.type = 'number';
      input.min = '0';
      input.step = '1';
      input.setAttribute('aria-label', 'Gold you offer');
      input.addEventListener('change', submitGold);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') submitGold();
      });
      gold.appendChild(input);
    } else {
      const amount = el('span', 'tp-gold-amount', '0');
      amount.id = 'tp-gold-them';
      gold.appendChild(amount);
    }
    box.appendChild(gold);
    return box;
  }

  // ── Rendering ──────────────────────────────────────────────────────────────

  function offered(key) {
    const mine = state.data && state.data.you && state.data.you.items;
    const hit = (mine || []).find((it) => it.key === key);
    return hit ? hit.count : 0;
  }

  function render() {
    const d = state.data;
    if (!d) return;
    const you = d.you || {};
    const them = d.them || {};
    const partner = d.partner || 'Someone';

    $('tp-title').textContent = `Trading with ${partner}`;
    $('tp-name-them').textContent = `${partner}'s offer`;

    renderSide('you', you, true);
    renderSide('them', them, false);

    const input = $('tp-gold-input');
    if (input && document.activeElement !== input) input.value = String(you.gold || 0);
    if (input) input.disabled = Boolean(you.locked);
    $('tp-gold-have').textContent = `(${state.goldOnHand} on hand)`;
    $('tp-gold-them').textContent = String(them.gold || 0);

    renderPack();

    const lock = $('tp-lock');
    lock.textContent = you.locked ? 'Unlock' : 'Lock offer';
    lock.classList.toggle('tp-quiet', Boolean(you.locked));
    const accept = $('tp-accept');
    accept.disabled = !(you.locked && them.locked) || Boolean(you.accepted);
    accept.textContent = you.accepted ? 'Accepted' : 'Accept';

    $('tp-hint').textContent = hint(you, them, partner);
  }

  function hint(you, them, partner) {
    if (you.accepted && !them.accepted) return `Waiting for ${partner} to accept.`;
    if (them.accepted && !you.accepted) return `${partner} accepted. Accept to close the deal.`;
    if (you.locked && them.locked) return 'Both offers are locked. Check them, then Accept.';
    if (you.locked) return `Waiting for ${partner} to lock their offer.`;
    if (them.locked) return `${partner} locked their offer. Lock yours when ready.`;
    return 'Click an item in your pack to offer it. Any change unlocks both sides.';
  }

  function renderSide(who, s, mine) {
    const box = $(`tp-side-${who}`);
    box.classList.toggle('locked', Boolean(s.locked));
    box.classList.toggle('accepted', Boolean(s.accepted));
    const chip = $(`tp-chip-${who}`);
    chip.className = 'tp-chip' + (s.accepted ? ' accepted' : s.locked ? ' locked' : '');
    chip.textContent = s.accepted ? 'Accepted' : s.locked ? 'Locked' : 'Open';

    const list = $(`tp-offer-${who}`);
    list.innerHTML = '';
    const items = s.items || [];
    if (items.length === 0) {
      list.appendChild(el('div', 'tp-empty', mine ? 'Nothing offered yet.' : 'Nothing offered.'));
      return;
    }
    for (const it of items) {
      const row = el('div', 'tp-row');
      row.appendChild(el('span', 'tp-row-name', it.name));
      row.appendChild(el('span', 'tp-row-count', `×${it.count}`));
      if (mine) {
        const locked = Boolean(s.locked);
        row.appendChild(button('tp-mini', '−', () => send('trade:offer', { key: it.key, count: it.count - 1 }), locked));
        const stack = state.inventory.find((p) => p.key === it.key);
        row.appendChild(button('tp-mini', '+', () => send('trade:offer', { key: it.key, count: it.count + 1 }), locked || !stack || stack.count <= it.count));
        row.appendChild(button('tp-mini', '×', () => send('trade:offer', { key: it.key, count: 0 }), locked));
      }
      list.appendChild(row);
    }
  }

  function renderPack() {
    const list = $('tp-pack-list');
    if (!list || !state.data) return;
    const you = state.data.you || {};
    const locked = Boolean(you.locked);
    const full = (you.items || []).length >= (state.data.maxItems || 12);
    list.classList.toggle('disabled', locked);
    list.innerHTML = '';

    const shown = state.inventory
      .map((p) => ({ ...p, left: p.count - offered(p.key) }))
      .filter((p) => p.left > 0)
      .filter((p) => !state.filter || String(p.name).toLowerCase().includes(state.filter));

    if (shown.length === 0) {
      list.appendChild(el('div', 'tp-empty', state.filter ? 'Nothing matches.' : 'Nothing left to offer.'));
      return;
    }
    for (const p of shown) {
      const already = offered(p.key);
      const blocked = locked || (full && already === 0);
      const row = el('div', 'tp-row');
      row.appendChild(el('span', 'tp-row-type', TYPE_LABELS[p.type] || ''));
      row.appendChild(el('span', 'tp-row-name', p.name));
      row.appendChild(el('span', 'tp-row-count', `×${p.left}`));
      const all = button('tp-mini', 'All', (event) => {
        event.stopPropagation();
        send('trade:offer', { key: p.key, count: p.count });
      }, blocked || p.left <= 1);
      row.appendChild(all);
      row.title = blocked ? '' : 'Offer one';
      row.onclick = () => {
        if (!blocked) send('trade:offer', { key: p.key, count: already + 1 });
      };
      list.appendChild(row);
    }
  }

  // ── Actions ────────────────────────────────────────────────────────────────

  function submitGold() {
    const input = $('tp-gold-input');
    if (!input || input.disabled) return;
    const amount = Math.max(0, Math.floor(Number(input.value) || 0));
    input.value = String(amount);
    const current = state.data && state.data.you ? state.data.you.gold || 0 : 0;
    if (amount !== current) send('trade:gold', { amount });
  }

  function toggleLock() {
    const you = state.data && state.data.you;
    send(you && you.locked ? 'trade:unlock' : 'trade:lock');
  }

  function take(data) {
    const d = normalizePayload(data);
    state.data = d;
    if (Array.isArray(d.inventory)) state.inventory = d.inventory;
    if (typeof d.goldOnHand === 'number') state.goldOnHand = d.goldOnHand;
  }

  function open(data) {
    build();
    take(data);
    state.filter = '';
    const search = $('tp-search');
    if (search) search.value = '';
    render();
    state.open = true;
    $('trade-panel').classList.add('open');
    $('trade-panel').setAttribute('aria-hidden', 'false');
    // The server gives the menu the mouse once it is drawn.
    send('trade:shown');
  }

  function update(data) {
    if (!state.open) return;
    take(data);
    render();
  }

  function hide() {
    state.open = false;
    state.data = null;
    state.inventory = [];
    const root = $('trade-panel');
    if (!root) return;
    root.classList.remove('open');
    root.setAttribute('aria-hidden', 'true');
  }

  /** The player closes the menu: that cancels the trade for both. */
  function cancel() {
    if (!state.open) return;
    hide();
    send('trade:cancel');
  }

  /** The server ended the trade (done, cancelled, walked away). */
  function closeFromServer() {
    hide();
  }

  function isOpen() {
    return state.open;
  }

  document.addEventListener('DOMContentLoaded', build);

  window.TradePanel = { open, update, close: cancel, closeFromServer, isOpen };
})();
