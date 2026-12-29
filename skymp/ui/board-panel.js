/**
 * board-panel.js — the contract board
 *
 * Open notices, the contracts of this character, and the form to post one. The
 * server (gamemode/notice-board-service.js) decides and moves the gold.
 */

(function () {
  'use strict';

  const ANSWER_MS = 2000;
  const NO_DRAFT = () => ({ title: '', text: '', kind: 'generic', reward: '', days: 3, signed: null });
  const state = { open: false, tab: 'open', data: null, texts: {}, shown: null, draft: NO_DRAFT() };
  const root = () => document.getElementById('board-panel');

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(label, onclick, quiet) {
    const b = el('button', quiet ? 'quiet' : '', label);
    b.type = 'button';
    b.onclick = onclick;
    return b;
  }

  function send(type, data) {
    if (typeof sendUiEvent === 'function') sendUiEvent(type, data || {});
  }

  /** Sends once; the button works again when no answer comes. */
  function ask(b, type, data) {
    b.disabled = true;
    setTimeout(() => { b.disabled = false; }, ANSWER_MS);
    send(type, data);
  }

  /** Moves gold or cannot be undone: asks once more. */
  function sure(label, again, type, id, quiet) {
    const b = button(label, () => {
      if (b.textContent === again) { ask(b, type, { id }); return; }
      b.textContent = again;
      setTimeout(() => { b.textContent = label; }, 3000);
    }, quiet);
    return b;
  }

  function timeLeft(ms) {
    const hours = Math.max(0, Math.round((ms - Date.now()) / 3600000));
    if (hours < 1) return 'less than an hour';
    if (hours < 48) return hours + (hours === 1 ? ' hour' : ' hours');
    return Math.round(hours / 24) + ' days';
  }

  function stateOf(n) {
    if (n.status === 'open') return n.mine ? 'Nobody has taken it yet.' : '';
    if (n.status === 'accepted') return n.mine ? 'Taken by ' + (n.worker || 'someone') + '.' : 'You are working on it.';
    if (n.status === 'delivered') return n.mine ? (n.worker || 'The worker') + ' says it is done. Paid by itself in ' + timeLeft(n.review) + '.' : 'Reported done. You are paid in ' + timeLeft(n.review) + ' at the latest.';
    return 'Contested. Staff will decide.';
  }

  function actionsOf(n) {
    if (n.away) return [];
    if (n.mine) {
      if (n.status === 'open') return [sure('Take down', 'Take it down?', 'board:cancel', n.id, true)];
      if (n.status === 'delivered') return [sure('Work is done, pay', 'Pay ' + n.reward + ' gold?', 'board:pay', n.id), sure('Not done', 'Call the staff?', 'board:dispute', n.id, true)];
      return [];
    }
    if (n.taken) return n.status === 'accepted' ? [sure('Report it done', 'All done?', 'board:done', n.id), sure('Give up', 'Give it up?', 'board:giveup', n.id, true)] : [];
    return [sure('Take contract', 'Take it?', 'board:accept', n.id)];
  }

  function noticeOf(n) {
    const box = el('div', 'bd-notice');
    box.appendChild(el('div', 'bd-name', n.title));
    box.appendChild(el('div', 'bd-note', n.kind + (n.mine ? ', posted by you' : n.signed ? ', signed ' + n.signed : ', unsigned')));
    box.appendChild(el('div', 'bd-gold', n.reward + ' gold'));
    if (n.away) box.appendChild(el('div', 'bd-note', 'Hangs in ' + n.away + '. Go there to change it.'));
    const now = stateOf(n);
    if (now) box.appendChild(el('div', 'bd-note', now));
    if (n.until && (n.status === 'open' || n.status === 'accepted')) box.appendChild(el('div', 'bd-note', 'Ends in ' + timeLeft(n.until)));
    if (state.shown === n.id) {
      box.appendChild(el('div', 'bd-text', state.texts[n.id] === undefined ? 'Reading.' : state.texts[n.id] || 'Nothing more is written.'));
      const row = el('div', 'bd-actions');
      row.append(...actionsOf(n), button('Fold', () => { state.shown = null; draw(); }, true));
      box.appendChild(row);
    } else {
      const row = el('div', 'bd-actions');
      row.appendChild(button('Read', () => { state.shown = n.id; if (state.texts[n.id] === undefined) send('board:look', { id: n.id }); draw(); }));
      box.appendChild(row);
    }
    return box;
  }

  function field(parent, label, node, id) {
    const box = el('div');
    const l = el('label', '', label);
    l.htmlFor = id;
    node.id = id;
    box.append(l, node);
    parent.appendChild(box);
    return node;
  }

  function options(select, list, value) {
    for (const [v, label] of list) {
      const o = el('option', '', label);
      o.value = v;
      select.appendChild(o);
    }
    select.value = String(value);
  }

  function form() {
    const d = state.draft;
    if (d.signed === null) d.signed = state.data.name || '';
    const box = el('div', 'bd-form');
    const title = field(box, 'What do you need?', el('input'), 'bd-title');
    title.maxLength = 80;
    const text = field(box, 'The work, and where to find you', el('textarea'), 'bd-text');
    text.maxLength = state.data.maxText;
    const pair = el('div', 'bd-pair');
    const kind = field(pair, 'Kind of work', el('select'), 'bd-kind');
    options(kind, Object.entries(state.data.kinds), d.kind);
    const reward = field(pair, 'Reward in gold', el('input'), 'bd-reward');
    reward.inputMode = 'numeric';
    reward.maxLength = 6;
    const days = field(pair, 'Time to get it done', el('select'), 'bd-days');
    options(days, state.data.days.map((n) => [String(n), n === 1 ? '1 day' : n + ' days']), d.days);
    box.appendChild(pair);
    const signed = field(box, 'Signed by (leave empty to stay unnamed)', el('input'), 'bd-signed');
    signed.maxLength = 60;
    const inputs = { title, text, kind, reward, days, signed };
    for (const [key, node] of Object.entries(inputs)) {
      if (node.tagName !== 'SELECT') node.value = d[key];
      node.oninput = () => { d[key] = node.value; };
    }
    const row = el('div', 'bd-actions');
    const go = button('Post notice', () => ask(go, 'board:post', { title: d.title, text: d.text, kind: d.kind, reward: Number(d.reward), days: Number(d.days), signed: d.signed }));
    row.append(go, el('div', 'bd-note', 'The reward is taken from you now and held until the work is done.'));
    box.appendChild(row);
    return box;
  }

  function draw() {
    const r = root();
    const old = r.querySelector('.bd-body');
    const top = old ? old.scrollTop : 0;
    r.textContent = '';
    const shell = el('div', 'bd-shell');
    const head = el('div', 'bd-head');
    head.appendChild(el('div', 'bd-title', (state.data.place ? state.data.place + ' ' : '') + 'Notice Board'));
    const own = state.data.own;
    for (const [tab, label] of [['open', 'Open contracts'], ['own', 'Yours' + (own.length ? ' (' + own.length + ')' : '')], ['post', 'Post a notice']]) {
      const b = button(label, () => { state.tab = tab; state.shown = null; draw(); });
      b.setAttribute('aria-pressed', String(state.tab === tab));
      head.appendChild(b);
    }
    head.appendChild(button('Close', close));
    shell.appendChild(head);
    const body = el('div', 'bd-body');
    if (state.tab === 'post') body.appendChild(form());
    else {
      const list = state.tab === 'own' ? own : state.data.notices;
      if (!list.length) body.appendChild(el('div', 'bd-empty', state.tab === 'own' ? 'You have no contracts running.' : 'No open contracts right now.'));
      else {
        const grid = el('div', 'bd-grid');
        for (const n of list) grid.appendChild(noticeOf(n));
        body.appendChild(grid);
      }
    }
    shell.appendChild(body);
    r.appendChild(shell);
    body.scrollTop = top;
  }

  function open(data) {
    if (!data || !Array.isArray(data.notices)) return;
    state.data = data;
    state.texts = {};
    state.shown = null;
    if (!state.open) state.tab = 'open';
    draw();
    state.open = true;
    root().classList.add('open');
    root().setAttribute('aria-hidden', 'false');
    send('board:shown');
  }

  function update(data) {
    if (!state.open || !data || !Array.isArray(data.notices)) return;
    state.data = data;
    // Drawing the form again would take the cursor away from it.
    if (state.tab !== 'post') draw();
  }

  function text(data) {
    if (!data) return;
    state.texts[data.id] = data.text;
    if (state.open && state.shown === data.id) draw();
  }

  function posted() {
    state.draft = NO_DRAFT();
    state.tab = 'own';
    if (state.open) draw();
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    root().classList.remove('open');
    root().setAttribute('aria-hidden', 'true');
    send('board:close');
  }

  window.addEventListener('keydown', (event) => { if (state.open && event.key === 'Escape') close(); });
  // Esc and F6 take the keyboard away before the panel sees the key.
  window.addEventListener('skymp5-client:browserUnfocused', close);

  window.BoardPanel = { open, update, text, posted, close, isOpen: () => state.open };
})();
