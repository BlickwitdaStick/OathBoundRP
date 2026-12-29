/**
 * texts-panel.js — the desk, the page and the raven
 *
 * Writes letters and books, reads the ones carried and sends letters. The
 * server (gamemode/written-texts-service.js) checks everything; a text being
 * written stays here until the server has it, also when the panel is closed.
 */

(function () {
  'use strict';

  const ANSWER_MS = 2000;
  /** draft: { kind, title, pages, at } */
  const state = { open: false, view: null, desk: null, page: null, people: null, find: '', draft: null };
  const root = () => document.getElementById('texts-panel');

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

  /** A button that asks once more before it acts. */
  function sure(label, again, act) {
    const b = button(label, () => {
      if (b.textContent === again) { act(b); return; }
      b.textContent = again;
      setTimeout(() => { b.textContent = label; }, 3000);
    }, true);
    return b;
  }

  function sheet(title) {
    const r = root();
    r.textContent = '';
    const shell = el('div', 'tx-sheet');
    const head = el('div', 'tx-head');
    head.appendChild(el('div', 'tx-title', title));
    head.appendChild(button('Close', close, true));
    shell.appendChild(head);
    const body = el('div', 'tx-body');
    shell.appendChild(body);
    const bar = el('div', 'tx-bar');
    shell.appendChild(bar);
    r.appendChild(shell);
    return { body, bar };
  }

  const NOUN = { letter: 'a letter', book: 'a book' };
  const costOf = (list) => list.map((c) => c.name + (c.count > 1 ? ' x' + c.count : '')).join(', ');

  function drawDesk() {
    const { body, bar } = sheet('Your desk');
    for (const [kind, k] of Object.entries(state.desk.kinds)) {
      const row = el('div', 'tx-row');
      const main = el('div');
      main.appendChild(el('div', '', 'Write ' + NOUN[kind]));
      main.appendChild(el('div', 'tx-note', 'Uses ' + costOf(k.cost) + '. You need a ' + k.tools.join(' and an ') + ' with you.'));
      if (k.missing.length) main.appendChild(el('div', 'tx-note tx-lack', 'Missing: ' + k.missing.join(', ')));
      row.appendChild(main);
      const go = button(state.draft && state.draft.kind === kind ? 'Go on' : 'Write', () => {
        if (!state.draft || state.draft.kind !== kind) state.draft = { kind, title: '', pages: [''], at: 0 };
        drawWrite();
      });
      go.disabled = k.missing.length > 0;
      row.appendChild(go);
      body.appendChild(row);
    }
    body.appendChild(el('div', 'tx-section', 'Letters and books you carry'));
    if (!state.desk.own.length) body.appendChild(el('div', 'tx-note', 'None yet.'));
    for (const t of state.desk.own) {
      const row = el('div', 'tx-row');
      row.appendChild(el('div', '', t.title));
      row.appendChild(el('span', 'tx-note', t.kind === 'letter' ? 'Letter' : 'Book'));
      const read = button('Read', () => ask(read, 'texts:read', { id: t.id, page: 0 }));
      row.appendChild(read);
      body.appendChild(row);
    }
    bar.remove();
    state.view = 'desk';
  }

  function drawWrite() {
    const d = state.draft;
    const k = state.desk.kinds[d.kind];
    const { body, bar } = sheet(d.kind === 'letter' ? 'A letter' : 'A book');
    const label = el('label', '', d.kind === 'letter' ? 'Subject, seen on the outside' : 'Title');
    label.htmlFor = 'tx-name';
    const title = el('input');
    title.id = 'tx-name';
    title.maxLength = k.title;
    title.value = d.title;
    title.oninput = () => { d.title = title.value; };
    const text = el('textarea');
    text.maxLength = k.page;
    text.value = d.pages[d.at];
    text.setAttribute('aria-label', 'Text');
    const left = el('span', 'tx-note');
    const count = () => { left.textContent = (k.pages > 1 ? 'Page ' + (d.at + 1) + ' of ' + d.pages.length + ', ' : '') + (k.page - text.value.length) + ' letters left'; };
    text.oninput = () => { d.pages[d.at] = text.value; count(); };
    count();
    body.append(label, title, text);
    if (k.pages > 1) {
      const turn = (n) => { d.at = n; drawWrite(); root().querySelector('textarea').focus(); };
      const back = button('Page back', () => turn(d.at - 1), true);
      back.disabled = d.at === 0;
      const last = d.at === d.pages.length - 1;
      const next = button(last ? 'New page' : 'Next page', () => { if (last) d.pages.push(''); turn(d.at + 1); }, true);
      next.disabled = last && d.pages.length >= k.pages;
      bar.append(back, next);
    }
    bar.append(left, el('span', 'tx-grow'), button('Back', () => { send('texts:desk'); drawDesk(); }, true));
    const done = button(d.kind === 'letter' ? 'Finish letter' : 'Bind book', () => ask(done, 'texts:write', { kind: d.kind, title: d.title, pages: d.pages }));
    bar.appendChild(done);
    state.view = 'write';
  }

  function drawPage() {
    const p = state.page;
    const { body, bar } = sheet(p.title);
    body.appendChild(el('div', 'tx-text', p.text));
    if (p.pages > 1) {
      const back = button('Page back', () => ask(back, 'texts:read', { id: p.id, page: p.page - 1 }), true);
      back.disabled = p.page === 0;
      const next = button('Next page', () => ask(next, 'texts:read', { id: p.id, page: p.page + 1 }), true);
      next.disabled = p.page >= p.pages - 1;
      bar.append(back, el('span', 'tx-note', 'Page ' + (p.page + 1) + ' of ' + p.pages), next);
    }
    bar.append(el('span', 'tx-grow'), sure('Burn', 'Burn it?', (b) => ask(b, 'texts:burn', { id: p.id })));
    if (p.kind === 'letter') bar.appendChild(button('Send by raven', () => { state.people = null; state.find = ''; send('texts:people'); drawSend(); }));
    else {
      const again = button('Copy the book', () => ask(again, 'texts:copy', { id: p.id }), true);
      again.title = 'Uses ' + costOf(p.copy);
      bar.appendChild(again);
    }
    state.view = 'page';
  }

  function drawSend() {
    const p = state.page;
    const { body, bar } = sheet('Send "' + p.title + '"');
    const label = el('label', '', 'Full name, or pick someone you know');
    label.htmlFor = 'tx-to';
    const name = el('input');
    name.id = 'tx-to';
    name.maxLength = 80;
    name.value = state.find;
    const list = el('div');
    const fill = () => {
      list.textContent = '';
      if (!state.people) { list.appendChild(el('div', 'tx-note', 'Looking up who you know.')); return; }
      const want = state.find.trim().toLowerCase();
      const some = state.people.filter((x) => x.name.toLowerCase().includes(want));
      if (!some.length) list.appendChild(el('div', 'tx-note', want ? 'Nobody you know has that name. The raven will look for it.' : 'You know nobody by name yet.'));
      for (const x of some) {
        const row = el('div', 'tx-row');
        row.appendChild(el('div', '', x.name));
        const go = button('Send', () => ask(go, 'texts:send', { id: p.id, to: x.id }));
        row.appendChild(go);
        list.appendChild(row);
      }
    };
    name.oninput = () => { state.find = name.value; byName.disabled = !name.value.trim(); fill(); };
    const byName = button('Send to this name', () => ask(byName, 'texts:send', { id: p.id, name: name.value }));
    byName.disabled = !name.value.trim();
    body.append(label, name, list);
    fill();
    bar.append(el('span', 'tx-note', 'A raven costs ' + p.raven.gold + ' gold and takes about ' + p.raven.minutes + ' minutes.'), el('span', 'tx-grow'), button('Back', drawPage, true), byName);
    state.view = 'send';
    name.focus();
  }

  function show() {
    if (state.open) return;
    state.open = true;
    root().classList.add('open');
    root().setAttribute('aria-hidden', 'false');
    send('texts:shown');
  }

  function desk(data) {
    if (!data || !data.kinds) return;
    state.desk = data;
    // An answer that comes late must not wipe what they are writing.
    if (!state.open || state.view === 'desk') drawDesk();
    show();
  }

  function page(data) {
    if (!data) return;
    state.page = data;
    drawPage();
    show();
  }

  function people(data) {
    state.people = (data && data.people) || [];
    if (state.open && state.view === 'send') drawSend();
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    state.view = null;
    root().classList.remove('open');
    root().setAttribute('aria-hidden', 'true');
    send('texts:close');
  }

  window.addEventListener('keydown', (event) => { if (state.open && event.key === 'Escape') close(); });
  // Esc and F6 take the keyboard away before the panel sees the key.
  window.addEventListener('skymp5-client:browserUnfocused', close);

  window.TextsPanel = { desk, page, people, done: () => { state.draft = null; }, close, isOpen: () => state.open };
})();
