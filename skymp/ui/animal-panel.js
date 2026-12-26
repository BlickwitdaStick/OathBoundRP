/**
 * animal-panel.js — tamed animals, offers and the stable
 *
 * Only shows what gamemode/beast-tamer-service.js and horse-service.js send
 * and sends back what is pressed; the server decides.
 */

(function () {
  'use strict';

  const RIDERS = [['owner', 'Only me'], ['group', 'My group'], ['everyone', 'Everyone']];
  const state = { open: false, more: null };
  const $ = (id) => document.getElementById(id);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(text, onclick, options) {
    const b = el('button', options && options.on ? 'on' : '', text);
    b.type = 'button';
    b.disabled = Boolean(options && options.off);
    b.onclick = onclick;
    return b;
  }

  function send(type, data) {
    if (typeof sendUiEvent === 'function') sendUiEvent(type, data || {});
  }

  const order = (animal, what, more) => send('animals:order', Object.assign({ id: animal.id, what }, more || {}));

  function pick(options, value, onchange) {
    const s = el('select');
    for (const [code, name] of options) {
      const o = el('option', '', name);
      o.value = code;
      s.appendChild(o);
    }
    if (value !== null) s.value = value;
    if (onchange) s.onchange = () => onchange(s.value);
    return s;
  }

  function line(...nodes) {
    const l = el('div', 'an-line');
    for (const n of nodes) if (n) l.appendChild(n);
    return l;
  }

  function moreOf(animal, data) {
    const box = el('div');
    const name = el('input');
    name.value = animal.name;
    name.maxLength = 24;
    box.appendChild(line(el('span', 'an-label', 'Name'), name, button('Save', () => order(animal, 'name', { name: name.value }))));
    if (animal.carries) {
      box.appendChild(line(el('span', 'an-label', 'Who may ride'), pick(RIDERS, animal.riders, (riders) => order(animal, 'riders', { riders }))));
    }
    if (data.people.length) {
      const buyer = pick(data.people.map((p) => [String(p.id), p.name]), null);
      const price = el('input', 'an-price');
      price.type = 'number';
      price.min = '0';
      price.value = '0';
      box.appendChild(line(el('span', 'an-label', 'Offer to'), buyer, el('span', 'an-label', 'for gold (0 is a gift)'), price,
        button('Offer', () => order(animal, 'sell', { buyer: Number(buyer.value), price: Math.floor(Number(price.value)) }), { off: animal.ridden })));
    } else box.appendChild(line(el('span', 'an-label', 'To sell or give it, stand next to someone.')));
    const go = button('Let it go', () => {
      if (go.sure) { order(animal, 'release'); return; }
      go.sure = true;
      go.textContent = 'Really let it go';
    }, { off: animal.ridden });
    box.appendChild(line(go));
    return box;
  }

  function rowOf(animal, data) {
    const row = el('div', 'an-row');
    const head = el('div');
    head.appendChild(el('span', 'an-name', animal.name));
    head.appendChild(el('span', 'an-kind', animal.kind));
    row.appendChild(head);
    const notes = ['Health ' + animal.health + '%', animal.ridden ? 'being ridden' : animal.mode === 'follow' ? 'following you' : animal.far ? 'waiting far from here' : 'waiting'];
    if (animal.milk !== null) notes.push(animal.milk > 0 ? 'milk in ' + animal.milk + ' min' : 'has milk');
    row.appendChild(el('div', 'an-note', notes.join(' · ')));
    row.appendChild(line(
      button('Call', () => order(animal, 'call'), { off: animal.ridden }),
      button('Follow', () => order(animal, 'follow'), { on: animal.mode === 'follow', off: animal.ridden || animal.far }),
      button('Stay', () => order(animal, 'stay'), { on: animal.mode === 'stay', off: animal.ridden }),
      button('Feed', () => order(animal, 'feed'), { off: !animal.near || animal.health >= 100 }),
      button(state.more === animal.id ? 'Less' : 'More', () => { state.more = state.more === animal.id ? null : animal.id; render(data); })
    ));
    if (animal.near && animal.health < 100) row.appendChild(el('div', 'an-note', 'Eats ' + animal.eats + '.'));
    if (state.more === animal.id) row.appendChild(moreOf(animal, data));
    return row;
  }

  function frame(title, body, onclose) {
    const root = $('animal-panel');
    root.textContent = '';
    const shell = el('div', 'an-shell');
    const head = el('div', 'an-head');
    head.appendChild(el('div', 'an-title', title));
    head.appendChild(button('Close', onclose || close));
    shell.appendChild(head);
    shell.appendChild(body);
    root.appendChild(shell);
  }

  function render(data) {
    state.offer = null;
    const old = $('animal-panel').querySelector('.an-list');
    const top = old ? old.scrollTop : 0;
    const list = el('div', 'an-list');
    for (const animal of data.animals) list.appendChild(rowOf(animal, data));
    if (!data.animals.length) list.appendChild(el('div', 'an-note', 'You have no animals.'));
    frame('Your animals ' + data.animals.length + '/' + data.limit, list);
    list.scrollTop = top;
  }

  function show() {
    state.open = true;
    $('animal-panel').classList.add('open');
    $('animal-panel').setAttribute('aria-hidden', 'false');
    send('animals:shown');
  }

  function open(data) {
    if (!data || !Array.isArray(data.animals)) return;
    state.kind = 'list';
    state.more = data.selected || null;
    render(data);
    show();
  }

  function update(data) {
    if (state.open && state.kind === 'list' && data && Array.isArray(data.animals)) render(data);
  }

  function offer(data) {
    if (!data || !data.id) return;
    state.kind = 'offer';
    const body = el('div');
    body.appendChild(el('div', '', data.from + (data.price > 0 ? ' offers you ' + data.name + ' (' + data.kind + ') for ' + data.price + ' gold.' : ' wants to give you ' + data.name + ' (' + data.kind + ').')));
    body.appendChild(line(button(data.price > 0 ? 'Buy' : 'Take', () => reply(true)), button('No', () => reply(false))));
    frame('An offer', body);
    state.offer = data.id;
    show();
  }

  function reply(yes) {
    const id = state.offer;
    state.offer = null;
    if (id) send('animals:answer', { id, yes });
    close();
  }

  function stable(data) {
    if (!data || !Array.isArray(data.horses)) return;
    state.kind = 'stable';
    state.offer = null;
    const body = el('div', 'an-list');
    body.appendChild(el('div', 'an-note', 'A saddled horse costs ' + data.price + ' gold. You have ' + data.gold + '.'));
    for (const h of data.horses) {
      const row = el('div', 'an-row');
      row.appendChild(line(el('span', 'an-name', h.name), button('Buy', (e) => {
        for (const b of body.querySelectorAll('button')) b.disabled = true;
        send('animals:buy', { horse: h.code });
        setTimeout(() => { for (const b of body.querySelectorAll('button')) b.disabled = data.gold < data.price; }, 2000);
      }, { off: data.gold < data.price })));
      body.appendChild(row);
    }
    frame(data.stable + ' stables', body);
    show();
  }

  function close() {
    if (!state.open) return;
    // Closing an offer is a no.
    if (state.offer) { const id = state.offer; state.offer = null; send('animals:answer', { id, yes: false }); }
    state.open = false;
    $('animal-panel').classList.remove('open');
    $('animal-panel').setAttribute('aria-hidden', 'true');
    send('animals:close');
  }

  window.addEventListener('keydown', (event) => { if (state.open && event.key === 'Escape') close(); });
  // Esc and F6 take the keyboard away before the panel sees the key.
  window.addEventListener('skymp5-client:browserUnfocused', close);

  window.AnimalPanel = { open, update, offer, stable, close, isOpen: () => state.open };
})();
