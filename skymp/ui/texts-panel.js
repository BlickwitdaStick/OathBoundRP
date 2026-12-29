/**
 * texts-panel.js — the blank page, the reader and the raven
 *
 * Opens a blank note or book to write in, reads written ones and sends notes.
 * The server (gamemode/written-texts-service.js) checks everything; a text
 * being written stays here until the server has it, also when the panel is
 * closed.
 */

(function () {
  'use strict';

  const ANSWER_MS = 2000;
  /** desk: the blank that is open; drafts: kind -> { title, pages, at } */
  const state = { open: false, view: null, desk: null, page: null, people: null, find: '', drafts: {} };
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

  function drawWrite() {
    const k = state.desk;
    const letter = k.kind === 'letter';
    const d = state.drafts[k.kind] = state.drafts[k.kind] || { title: '', pages: [''], at: 0 };
    const { body, bar } = sheet(letter ? 'Blank note' : 'Blank book');
    const label = el('label', '', letter ? 'Subject, seen on the outside' : 'Title');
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
    bar.append(left, el('span', 'tx-grow'));
    if (k.missing.length) bar.appendChild(el('span', 'tx-note tx-lack', 'You need: ' + k.missing.join(', ')));
    const done = button(letter ? 'Finish note' : 'Finish book', () => ask(done, 'texts:write', { kind: k.kind, title: d.title, pages: d.pages }));
    done.disabled = k.missing.length > 0;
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
      again.title = 'Uses a ' + p.copy;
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
    if (!data || !data.kind) return;
    state.desk = data;
    drawWrite();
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

  window.TextsPanel = { desk, page, people, done: () => { if (state.desk) delete state.drafts[state.desk.kind]; }, close, isOpen: () => state.open };
})();
