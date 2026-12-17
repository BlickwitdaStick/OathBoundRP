/**
 * ledger-panel.js — the business ledger (gamemode/payroll-service.js)
 *
 * Opened by pressing E on a Business Ledger. Staff see their shift and pay and
 * clock in or out; whoever runs the business also hires, sets wages, lets
 * people go, picks the strongbox and reads the shifts. The server sends the
 * whole page back (`ledger:data`) after every action.
 */

(function () {
  'use strict';

  const state = { open: false, data: null, openedAt: 0, timer: null };
  const OPEN_KEY_GUARD_MS = 400;

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function button(className, text, onClick) {
    const b = el('button', 'lg-btn' + (className ? ' ' + className : ''), text);
    b.type = 'button';
    b.onclick = onClick;
    return b;
  }

  function send(type, data) { sendUiEvent(type, data || {}); }

  function hours(seconds) {
    const m = Math.floor((Number(seconds) || 0) / 60);
    const h = Math.floor(m / 60);
    return h ? `${h}h ${m % 60}m` : `${m}m`;
  }

  function stat(label, value, cls) {
    const s = el('span', 'lg-stat' + (cls ? ' ' + cls : ''));
    s.appendChild(document.createTextNode(label + ' '));
    s.appendChild(el('b', null, value));
    return s;
  }

  function numberInput(value, cls) {
    const i = el('input', 'lg-input lg-num' + (cls ? ' ' + cls : ''));
    i.type = 'number';
    i.min = '0';
    i.max = String((state.data && state.data.maxWage) || 1000);
    i.value = value === undefined || value === null ? '' : String(value);
    return i;
  }

  function section(root, title) {
    root.appendChild(el('h3', 'lg-section', title));
  }

  function renderUnopened(body, d) {
    section(body, 'No one keeps these books');
    if (!d.options || !d.options.length) {
      body.appendChild(el('div', 'lg-empty', 'The pages are blank. A shop owner or a hold\'s leaders can keep their books here.'));
      return;
    }
    body.appendChild(el('div', 'lg-empty', 'Keep these books for:'));
    const list = el('div', 'lg-choices');
    d.options.forEach((o) => {
      const b = button('', `${o.label}${o.kind === 'org' ? ' (hold)' : ''}`, () => send('ledger:open-books', { kind: o.kind, id: o.id }));
      list.appendChild(b);
    });
    body.appendChild(list);
  }

  function renderMe(body, d) {
    if (!d.me) {
      if (!d.canManage) body.appendChild(el('div', 'lg-empty', 'You do not work here.'));
      return;
    }
    const me = d.me;
    section(body, 'Your work');
    const stats = el('div', 'lg-stats');
    stats.appendChild(stat('Wage', `${me.wage} gold/h`));
    stats.appendChild(stat('This week', hours(me.weekSeconds)));
    stats.appendChild(stat('All time', hours(me.totalSeconds)));
    stats.appendChild(stat('Paid', `${me.totalPaid} gold`));
    if (me.owed > 0) stats.appendChild(stat('Owed to you', `${me.owed} gold`, 'lg-owed'));
    body.appendChild(stats);
    const row = el('div', 'lg-row');
    if (!me.active) {
      row.appendChild(el('div', 'lg-empty', 'You no longer work here.'));
    } else if (me.onShift) {
      row.appendChild(el('span', 'lg-on', `On shift for ${hours(me.shiftSeconds)}`));
      row.appendChild(button('', 'Clock out', () => send('ledger:clock-out')));
    } else {
      row.appendChild(button('', 'Clock in', () => send('ledger:clock-in')));
    }
    body.appendChild(row);
  }

  function renderStaff(body, d) {
    section(body, 'Strongbox');
    const box = el('div', 'lg-row');
    box.appendChild(el('span', null, d.strongbox && d.strongbox.set
      ? `Holds ${d.strongbox.gold === null ? '?' : d.strongbox.gold} gold. Wages are paid from it.`
      : 'No strongbox yet. Wages cannot be paid until one is picked.'));
    box.appendChild(button('lg-small', d.strongbox && d.strongbox.set ? 'Change' : 'Pick strongbox', () => send('ledger:pick-box')));
    body.appendChild(box);

    section(body, 'Staff');
    if (!d.employees || !d.employees.length) {
      body.appendChild(el('div', 'lg-empty', 'Nobody is hired yet.'));
    } else {
      const table = el('table');
      const head = el('tr');
      ['Name', 'Wage/h', 'Week', 'All time', 'Paid', 'Owed', ''].forEach((h) => head.appendChild(el('th', null, h)));
      table.appendChild(head);
      d.employees.forEach((e) => {
        const tr = el('tr', e.active ? '' : 'lg-gone');
        const name = el('td');
        name.appendChild(document.createTextNode(e.name + (e.number ? ` #${e.number}` : '')));
        if (e.onShift) name.appendChild(el('span', 'lg-on', ' · on shift'));
        if (!e.active) name.appendChild(el('span', null, ' · let go'));
        tr.appendChild(name);
        const wageTd = el('td');
        if (e.active) {
          const w = numberInput(e.wage, 'lg-wage-input');
          w.onchange = () => send('ledger:wage', { characterId: e.characterId, wage: Number(w.value) });
          wageTd.appendChild(w);
        } else {
          wageTd.textContent = '—';
        }
        tr.appendChild(wageTd);
        tr.appendChild(el('td', 'lg-num-cell', hours(e.weekSeconds)));
        tr.appendChild(el('td', 'lg-num-cell', hours(e.totalSeconds)));
        tr.appendChild(el('td', 'lg-num-cell', e.totalPaid));
        tr.appendChild(el('td', 'lg-num-cell' + (e.owed > 0 ? ' lg-owed' : ''), e.owed || '—'));
        const act = el('td', 'lg-num-cell');
        if (e.active) act.appendChild(button('lg-small lg-danger', 'Let go', () => send('ledger:fire', { characterId: e.characterId })));
        tr.appendChild(act);
        table.appendChild(tr);
      });
      body.appendChild(table);
    }

    section(body, 'Hire');
    const row = el('div', 'lg-row');
    const num = el('input', 'lg-input lg-num');
    num.placeholder = 'Char #';
    const wage = numberInput(10);
    row.appendChild(num);
    row.appendChild(wage);
    row.appendChild(el('span', 'lg-empty', 'gold/h'));
    row.appendChild(button('lg-small', 'Hire', () => send('ledger:hire', { number: num.value, wage: Number(wage.value) })));
    body.appendChild(row);
    if (d.nearby && d.nearby.length) {
      const near = el('div', 'lg-row');
      near.appendChild(el('span', 'lg-empty', 'Near you:'));
      d.nearby.forEach((p) => {
        near.appendChild(button('lg-small', `Hire ${p.name}${p.number ? ` #${p.number}` : ''}`,
          () => send('ledger:hire', { characterId: p.characterId, wage: Number(wage.value) })));
      });
      body.appendChild(near);
    }
  }

  function renderShifts(body, d) {
    section(body, d.canManage ? 'Recent shifts' : 'Your recent shifts');
    if (!d.shifts || !d.shifts.length) {
      body.appendChild(el('div', 'lg-empty', 'No shifts yet.'));
      return;
    }
    const table = el('table');
    const head = el('tr');
    ['Who', 'Started', 'Worked', 'Paid', 'Owed'].forEach((h) => head.appendChild(el('th', null, h)));
    table.appendChild(head);
    d.shifts.forEach((s) => {
      const tr = el('tr');
      const who = el('td', null, s.name);
      if (s.open) who.appendChild(el('span', 'lg-on', ' · now'));
      tr.appendChild(who);
      const t = new Date(s.startedAt);
      tr.appendChild(el('td', null, `${t.toLocaleDateString()} ${t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`));
      tr.appendChild(el('td', 'lg-num-cell', hours(s.seconds)));
      tr.appendChild(el('td', 'lg-num-cell', s.paid));
      tr.appendChild(el('td', 'lg-num-cell' + (s.owed > 0 ? ' lg-owed' : ''), s.owed || '—'));
      table.appendChild(tr);
    });
    body.appendChild(table);
  }

  function build() {
    const root = $('ledger-panel');
    if (!root || $('lg-shell')) return;
    const shell = el('div', 'lg-shell');
    shell.id = 'lg-shell';
    shell.appendChild(button('lg-close', '×', () => close()));
    const kind = el('div', 'lg-kind');
    kind.id = 'lg-kind';
    shell.appendChild(kind);
    const title = el('h2', 'lg-title', 'Business Ledger');
    title.id = 'lg-title';
    shell.appendChild(title);
    const msg = el('div', 'lg-message');
    msg.id = 'lg-message';
    shell.appendChild(msg);
    const body = el('div', 'lg-body');
    body.id = 'lg-body';
    shell.appendChild(body);
    root.appendChild(shell);
  }

  function render() {
    build();
    const d = state.data || {};
    const body = $('lg-body');
    if (!body) return;
    // Keep what is being typed in the hire box across refreshes.
    const focused = document.activeElement && body.contains(document.activeElement);
    if (focused && document.activeElement.tagName === 'INPUT') return;
    $('lg-title').textContent = d.title || 'Business Ledger';
    $('lg-kind').textContent = d.kindLabel || '';
    $('lg-message').textContent = d.message || '';
    body.innerHTML = '';
    if (!d.opened) { renderUnopened(body, d); return; }
    renderMe(body, d);
    if (d.canManage) {
      renderStaff(body, d);
      const row = el('div', 'lg-row');
      row.appendChild(button('lg-small lg-danger', 'Close the books', () => send('ledger:close-books')));
      body.appendChild(row);
    }
    renderShifts(body, d);
  }

  function open(data) {
    build();
    state.open = true;
    state.openedAt = Date.now();
    const root = $('ledger-panel');
    root.classList.add('open');
    root.setAttribute('aria-hidden', 'false');
    update(data);
    if (state.timer) clearInterval(state.timer);
    // The shift clock on the page: ask for fresh numbers once a minute.
    state.timer = setInterval(() => { if (state.open) send('ledger:refresh'); }, 60000);
  }

  function hide() {
    state.open = false;
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
    const root = $('ledger-panel');
    if (root) {
      root.classList.remove('open');
      root.setAttribute('aria-hidden', 'true');
    }
  }

  function close() {
    if (!state.open) return;
    hide();
    send('ledger:close');
  }

  function update(data) {
    state.data = typeof normalizePayload === 'function' ? normalizePayload(data) : data;
    if (state.open) render();
  }

  window.addEventListener('keydown', (event) => {
    if (!state.open || event.repeat || Date.now() - state.openedAt < OPEN_KEY_GUARD_MS) return;
    if (event.key === 'Escape') close();
  });

  document.addEventListener('DOMContentLoaded', build);

  window.LedgerPanel = { open, close, hide, update, isOpen: () => state.open };
})();
