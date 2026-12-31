/**
 * holdstone-panel.js
 *
 * Menu opened at a holdstone (`gamemode/holdstone-service.js`). Every stone
 * belongs to an organization (a hold, town, faction, thanedom, council or clan).
 * Shows it, your rank, the rank ladder, members, parcels, and every
 * organization you are tied to. Buttons go back
 * through the SAME pipeline as the interaction menu (`interaction:execute`)
 * and are re-checked by the server; this file decides nothing.
 *
 * Server → CEF: `holdstone:open` / `holdstone:update` via `browserModal`.
 * `sendUiEvent` and `normalizePayload` are globals from index.html, which
 * loads before this file.
 */

(function () {
  'use strict';

  const state = { open: false, targetId: null, data: null, tab: 'stone' };

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function execute(action, data) {
    if (!state.targetId) return;
    sendUiEvent('interaction:execute', {
      action,
      targetType: 'object',
      targetId: state.targetId,
      data: data || {}
    });
  }

  /** Carved crest rune per kind of stone. */
  const KIND_RUNES = { hold: 'ᛟ', thanedom: 'ᚦ', town: 'ᚺ', faction: 'ᛉ', council: 'ᛞ', clan: 'ᛗ' };

  /** The rank ladder, highest first; the viewer's own rank is marked. */
  function renderRanks(ranks, yourRank) {
    const root = $('hs-ranks');
    root.innerHTML = '';
    if (!ranks || ranks.length === 0) {
      root.appendChild(el('div', 'hs-empty', 'No ranks are carved here yet.'));
      return;
    }
    const ladder = ranks.slice().sort((a, b) => (b.position || 0) - (a.position || 0));
    for (const rank of ladder) {
      const mine = yourRank && rank.name === yourRank;
      const step = el('div', 'hs-step' + (rank.isLeader ? ' leader' : '') + (mine ? ' mine' : ''));
      step.appendChild(el('span', 'hs-step-mark', rank.isLeader ? 'ᛝ' : '◆'));
      step.appendChild(el('span', 'hs-step-name', rank.name));
      if (mine) step.appendChild(el('span', 'hs-step-you', 'you'));
      else if (rank.isLeader) step.appendChild(el('span', 'hs-step-tag', 'leads'));
      if (rank.makes) step.appendChild(el('span', 'hs-step-tag', 'makes ' + plural(rank.makes, 'piece')));
      step.title = 'Key: ' + rank.key;
      root.appendChild(step);
    }
  }

  function renderMembers(data) {
    const members = data.members;
    const root = $('hs-members');
    root.innerHTML = '';
    if (!members || members.length === 0) {
      root.appendChild(el('div', 'hs-empty', 'No one has sworn to this stone yet.'));
      return;
    }
    for (const member of members) {
      const row = el('div', 'hs-row hs-member');
      row.appendChild(el('span', 'hs-row-name', member.name));
      if (member.canSet && member.number) {
        // Ranks at or above the leader's own are refused by the server; only those they may give are listed.
        const ranks = (data.ranks || []).filter((r) => r.canEdit || r.key === member.rankKey).sort((a, b) => b.position - a.position);
        const pick = select(ranks.map((r) => [r.key, r.name]), 'Rank of ' + member.name);
        pick.value = member.rankKey;
        pick.addEventListener('change', () => execute('holdstone.set_rank', { player: member.number, rank: pick.value }));
        row.appendChild(pick);
        row.appendChild(confirmButton('Remove', 'Click again to remove', () => execute('holdstone.set_rank', { player: member.number, rank: 'none' })));
      } else row.appendChild(el('span', 'hs-badge', member.rank));
      root.appendChild(row);
    }
  }

  function renderParcels(data) {
    const root = $('hs-parcels');
    root.innerHTML = '';
    const parcels = data.parcels || [];
    if (parcels.length === 0) {
      root.appendChild(el('div', 'hs-empty', 'No land is parcelled here.'));
      return;
    }
    for (const parcel of parcels) {
      const row = el('div', 'hs-row hs-parcel');
      const info = el('div', 'hs-row-info');
      info.appendChild(el('span', 'hs-row-name', parcel.name));
      const holderNames = (parcel.keyholders || []).map((k) => k.name);
      if (holderNames.length) info.appendChild(el('span', 'hs-row-meta', holderNames.join(', ')));
      renderDoors(parcel, info);
      const tax = parcel.tax;
      if (tax && (tax.weekly > 0 || tax.owed > 0)) {
        info.appendChild(el('span', 'hs-row-meta hs-parcel-tax' + (tax.owed > 0 ? ' warn' : ''), taxLine(tax)));
      }
      const holders = el('div', 'hs-keyholders');
      for (const k of (parcel.keyholders || [])) {
        if (!data.canManage) break;
        const chip = el('span', 'hs-chip');
        chip.appendChild(el('span', 'hs-chip-org', k.name));
        if (k.number) {
          const drop = el('button', 'hs-chip-x', '×');
          drop.type = 'button';
          drop.title = 'Remove this keyholder';
          drop.onclick = () => execute('holdstone.remove_keyholder', { parcelId: parcel.id, player: k.number });
          chip.appendChild(drop);
        }
        holders.appendChild(chip);
      }
      if (data.canManage) {
        const add = el('input', 'hs-keyholder-input');
        add.type = 'number';
        add.min = '1';
        add.max = '5000';
        add.placeholder = 'Player #';
        add.setAttribute('aria-label', 'New keyholder number');
        const addBtn = el('button', 'hs-btn', 'Add keyholder');
        addBtn.type = 'button';
        addBtn.onclick = () => {
          const player = parseInt(add.value, 10);
          if (player) execute('holdstone.add_keyholder', { parcelId: parcel.id, player });
        };
        holders.appendChild(add);
        holders.appendChild(addBtn);
      }
      if (data.canManage) {
        const edit = el('details', 'hs-fold hs-fold-small');
        edit.appendChild(el('summary', null, 'Keyholders'));
        edit.appendChild(holders);
        info.appendChild(edit);
        const change = el('details', 'hs-fold hs-fold-small');
        change.appendChild(el('summary', null, 'Rename or delete'));
        const name = input('text', 'New parcel name', { maxlength: 64 });
        change.appendChild(form([name, Object.assign(el('button', 'hs-btn', 'Rename'), { type: 'submit' }),
          confirmButton('Delete parcel', 'Click again to delete', () => execute('holdstone.delete_parcel', { parcelId: parcel.id }))],
        () => { if (name.value.trim()) execute('holdstone.rename_parcel', { parcelId: parcel.id, name: name.value.trim() }); }));
        info.appendChild(change);
      }
      if (tax && tax.canSet) {
        const fold = el('details', 'hs-fold hs-fold-small');
        fold.appendChild(el('summary', null, 'Weekly tax'));
        const amount = input('number', 'Septims a week', { min: 0, max: 10000, step: 1 });
        amount.value = String(tax.weekly || 0);
        fold.appendChild(form([
          amount,
          Object.assign(el('button', 'hs-btn', 'Set tax'), { type: 'submit' })
        ], () => execute('holdlaw.set_parcel_tax', { parcelId: parcel.id, amount: Math.max(0, parseInt(amount.value, 10) || 0) })));
        info.appendChild(fold);
      }
      row.appendChild(info);

      if (tax && tax.youOwe) {
        const pay = el('button', 'hs-btn', 'Pay ' + tax.owed + ' owed');
        pay.type = 'button';
        pay.onclick = () => execute('holdlaw.pay_parcel_tax', { parcelId: parcel.id });
        row.appendChild(pay);
      }

      const owned = parcel.status === 'Owned';
      row.appendChild(el('span', 'hs-lock ' + (owned ? 'locked' : 'open'), owned ? 'Owned' : 'Vacant'));

      if (data.canManage || parcel.mine) {
        const toggle = el('button', 'hs-btn', parcel.locked ? 'Unlock all' : 'Lock all');
        toggle.type = 'button';
        toggle.onclick = () => execute('holdstone.lock_parcel', { parcelId: parcel.id, locked: !parcel.locked });
        row.appendChild(toggle);
      }
      if (data.canManage) {
        const tool = el('button', 'hs-btn', 'Tool');
        tool.type = 'button';
        tool.title = 'Then press E on doors and containers to add or remove them.';
        tool.onclick = () => execute('holdstone.parcel_tool', { parcelId: parcel.id });
        row.appendChild(tool);
      }
      root.appendChild(row);
    }
  }

  function signForm(parcel, inside, value, placeholder) {
    const name = input('text', placeholder, { maxlength: 48 });
    name.value = value || '';
    return form([name, Object.assign(el('button', 'hs-btn', 'Set sign'), { type: 'submit' })],
      () => execute('holdstone.parcel_sign', { parcelId: parcel.id, inside, name: name.value.trim() }));
  }

  /** Folds left open stay open when the stone sends the list again. */
  const openFolds = new Set();

  function partFold(key, title) {
    const node = el('details', 'hs-fold hs-fold-small');
    if (openFolds.has(key)) node.open = true;
    node.addEventListener('toggle', () => { if (node.open) openFolds.add(key); else openFolds.delete(key); });
    node.appendChild(el('summary', null, title));
    return node;
  }

  /** Exterior doors with their sign, interior doors with theirs and the rooms. */
  function renderDoors(parcel, info) {
    const outsideTitle = 'Exterior doors (' + parcel.exteriorDoors + ')' + (parcel.sign ? ': ' + parcel.sign : '');
    if (!parcel.canSign) info.appendChild(el('span', 'hs-row-meta', outsideTitle));
    else {
      const outside = partFold('out' + parcel.id, outsideTitle);
      outside.appendChild(signForm(parcel, false, parcel.sign, 'Sign on the exterior doors'));
      info.appendChild(outside);
    }
    const insideTitle = 'Interior doors (' + parcel.interiorDoors + ')' + (parcel.interiorSign ? ': ' + parcel.interiorSign : '') +
      (parcel.rooms.length ? ' · ' + plural(parcel.rooms.length, 'room') : '');
    const inside = parcel.canSign || parcel.canRooms ? partFold('in' + parcel.id, insideTitle) : el('span', 'hs-row-meta', insideTitle);
    if (parcel.canSign) inside.appendChild(signForm(parcel, true, parcel.interiorSign, 'Sign on interior doors outside any room'));
    if (parcel.canRooms) {
      for (const room of parcel.rooms) inside.appendChild(renderRoom(parcel, room));
      const name = input('text', 'New room name', { maxlength: 48 });
      inside.appendChild(form([name, Object.assign(el('button', 'hs-btn', 'Add room'), { type: 'submit' })],
        () => { if (name.value.trim()) execute('holdstone.room_create', { parcelId: parcel.id, name: name.value.trim() }); }));
    }
    info.appendChild(inside);
    info.appendChild(el('span', 'hs-row-meta', 'Containers (' + parcel.containers + ')'));
  }

  function renderRoom(parcel, room) {
    const at = { parcelId: parcel.id, roomId: room.id };
    const box = partFold('room' + room.id, room.name + ' · ' + plural(room.doors, 'door') + ' · ' + plural(room.containers, 'container'));
    const name = input('text', 'Room name', { maxlength: 48 });
    name.value = room.name;
    box.appendChild(form([name, Object.assign(el('button', 'hs-btn', 'Rename'), { type: 'submit' }),
      button('Pick doors', () => execute('holdstone.room_tool', at)),
      confirmButton('Remove room', 'Click again to remove', () => execute('holdstone.room_delete', at))],
    () => { if (name.value.trim()) execute('holdstone.room_rename', { ...at, name: name.value.trim() }); }));
    const guests = el('div', 'hs-keyholders');
    for (const g of room.guests) {
      const chip = el('span', 'hs-chip');
      chip.appendChild(el('span', 'hs-chip-org', g.name));
      if (g.number) {
        const drop = el('button', 'hs-chip-x', '×');
        drop.type = 'button';
        drop.title = 'Take the room back';
        drop.onclick = () => execute('holdstone.room_guest_remove', { ...at, player: g.number });
        chip.appendChild(drop);
      }
      guests.appendChild(chip);
    }
    const number = el('input', 'hs-keyholder-input');
    number.type = 'number';
    number.min = '1';
    number.max = '5000';
    number.placeholder = 'Player #';
    guests.appendChild(number);
    guests.appendChild(button('Give the room', () => {
      const player = parseInt(number.value, 10);
      if (player) execute('holdstone.room_guest_add', { ...at, player });
    }));
    box.appendChild(guests);
    return box;
  }

  /** "Tax 50 Septims a week · 100 owed · next in 3 days" */
  function taxLine(tax) {
    const parts = [];
    if (tax.weekly > 0) parts.push('Tax ' + tax.weekly + ' Septims a week');
    if (tax.owed > 0) parts.push(tax.owed + ' owed');
    if (tax.weekly > 0 && tax.dueMs) {
      const days = Math.max(0, Math.ceil((tax.dueMs - Date.now()) / 86400000));
      parts.push(days <= 1 ? 'next within a day' : 'next in ' + days + ' days');
    }
    return parts.join(' · ');
  }

  function renderAllegiances(list) {
    const root = $('hs-allegiances');
    if (!root) return;
    root.innerHTML = '';
    if (!list || list.length === 0) {
      root.appendChild(el('div', 'hs-empty', 'You are tied to no stone yet.'));
      return;
    }
    for (const a of list) {
      const chip = el('span', 'hs-chip');
      chip.appendChild(el('span', 'hs-chip-org', a.name));
      chip.appendChild(el('span', 'hs-chip-rank', a.rank));
      chip.title = a.kind;
      root.appendChild(chip);
    }
  }

  /**
   * The rank and member fields are dropdowns built from the stone's ladder
   * and members. index.html ships plain inputs; they are swapped here so a
   * page without this file still has a working form.
   */
  function dropdown(id, label) {
    const old = $(id);
    if (!old || old.tagName === 'SELECT') return old;
    const select = el('select');
    select.id = id;
    select.setAttribute('aria-label', label);
    old.replaceWith(select);
    return select;
  }

  function fillOptions(select, options, keep) {
    if (!select) return;
    const previous = keep ? select.value : null;
    select.innerHTML = '';
    for (const [value, text] of options) {
      const opt = el('option', null, text);
      opt.value = value;
      select.appendChild(opt);
    }
    if (previous && options.some(([value]) => value === previous)) select.value = previous;
  }

  const OTHER_PLAYER = 'other';

  function renderForms(data) {
    const ladder = (data.ranks || []).slice().sort((a, b) => (b.position || 0) - (a.position || 0));
    fillOptions(dropdown('hs-rank-key', 'Rank'),
      ladder.map((r) => [r.key, r.name]).concat([['none', 'Remove from the stone']]), true);
    const members = (data.members || []).filter((m) => m.number);
    fillOptions(dropdown('hs-rank-member', 'Member'),
      members.map((m) => [String(m.number), m.name + ' (' + m.rank + ')'])
        .concat([[OTHER_PLAYER, 'Another player, by number']]), true);
    syncPlayerField();
    const ranks = ladder.map((r) => [r.key, r.name]);
    fillOptions($('hs-ladder-rank'), ranks, true);
    syncLadderButtons();
    fillOptions($('hs-ladder-below'), ladder.map((r) => [r.key, 'Below ' + r.name]), true);
  }

  function submitLadderRename(event) {
    event.preventDefault();
    const rank = $('hs-ladder-rank').value;
    const name = $('hs-ladder-name').value.trim();
    if (!rank || !name) return;
    execute('holdstone.rename_rank', { rank, name });
    $('hs-ladder-name').value = '';
  }

  /** Up, Down and Leads act on the rank picked in the ladder form. */
  function syncLadderButtons() {
    const pick = $('hs-ladder-rank');
    const leads = $('hs-ladder-leads');
    if (!pick || !leads || !state.data) return;
    const rank = (state.data.ranks || []).find((r) => r.key === pick.value);
    leads.textContent = rank && rank.isLeader ? 'Stop leading' : 'Let it lead';
    for (const id of ['hs-ladder-up', 'hs-ladder-down', 'hs-ladder-leads']) $(id).disabled = !rank || !rank.canEdit;
  }

  let removeArmed = null;

  function removeLadderRank() {
    const rank = $('hs-ladder-rank').value;
    const btn = $('hs-ladder-remove');
    if (!rank) return;
    if (removeArmed !== rank) {
      removeArmed = rank;
      btn.textContent = 'Click again to remove';
      return;
    }
    removeArmed = null;
    btn.textContent = 'Remove rank';
    execute('holdstone.remove_rank', { rank });
  }

  function submitLadderAdd(event) {
    event.preventDefault();
    const name = $('hs-ladder-new').value.trim();
    const below = $('hs-ladder-below').value;
    if (!name || !below) return;
    execute('holdstone.add_rank', { name, below });
    $('hs-ladder-new').value = '';
  }

  /** The number box shows only when "Another player" is picked. */
  function syncPlayerField() {
    const member = $('hs-rank-member');
    const number = $('hs-rank-player');
    if (!member || !number) return;
    number.classList.toggle('hs-hidden', member.value !== OTHER_PLAYER);
  }

  let leaveArmed = false;

  function renderLeave(member) {
    const anchor = $('hs-your-rank');
    let btn = $('hs-leave');
    if (!btn && anchor && anchor.parentNode) {
      btn = el('button', 'hs-btn hs-leave', 'Leave this stone');
      btn.id = 'hs-leave';
      btn.type = 'button';
      btn.onclick = () => {
        if (!leaveArmed) {
          leaveArmed = true;
          btn.textContent = 'Click again to give up your pledge';
          return;
        }
        execute('holdstone.leave', { confirm: true });
      };
      anchor.parentNode.insertBefore(btn, anchor.nextSibling);
    }
    if (!btn) return;
    leaveArmed = false;
    btn.textContent = 'Leave this stone';
    btn.classList.toggle('hs-hidden', !member);
  }

  function renderJoin(data) {
    const anchor = $('hs-your-rank');
    let btn = $('hs-join');
    if (!btn && anchor && anchor.parentNode) {
      btn = el('button', 'hs-btn hs-join', 'Join this Runestone');
      btn.id = 'hs-join';
      btn.type = 'button';
      btn.onclick = () => execute('holdstone.join', {});
      anchor.parentNode.insertBefore(btn, anchor.nextSibling);
    }
    if (!btn) return;
    const open = Boolean(data.joinRank) && !data.yourRank && !data.pledgedTo;
    btn.title = open ? 'You join as ' + data.joinRank : '';
    btn.classList.toggle('hs-hidden', !open);
  }

  function plural(n, word) {
    n = Number(n) || 0;
    return n + ' ' + word + (n === 1 ? '' : 's');
  }

  /** Which tabs this viewer gets; Law is marked when they owe a bounty or are banished. */
  function renderTabs(data) {
    const law = data.law || {};
    const shown = {
      stone: true,
      parcels: true,
      law: Boolean(law.holdId),
      lead: Boolean(data.canManage),
      rule: Boolean(law.canGovern)
    };
    if (!shown[state.tab]) state.tab = 'stone';
    const tabs = document.querySelectorAll ? document.querySelectorAll('#holdstone-panel [data-hs-tab]') : [];
    for (const t of tabs) {
      const name = t.getAttribute('data-hs-tab');
      t.classList.toggle('hs-hidden', !shown[name]);
      t.classList.toggle('active', name === state.tab);
      if (name === 'law') t.classList.toggle('warn', Boolean(law.yourBounty > 0 || law.youAreBanished));
      if (name === 'parcels') t.textContent = 'Parcels' + ((data.parcels || []).length ? ' (' + data.parcels.length + ')' : '');
    }
    const panes = document.querySelectorAll ? document.querySelectorAll('#holdstone-panel [data-hs-pane]') : [];
    for (const p of panes) p.classList.toggle('active', p.getAttribute('data-hs-pane') === state.tab);
  }

  function showTab(name) {
    state.tab = name;
    if (state.data) renderTabs(state.data);
  }

  function render(data) {
    state.data = data;
    if (data.targetId != null) state.targetId = data.targetId;
    const kind = String(data.kind || 'Runestone');
    $('hs-eyebrow').textContent = kind + (data.seat && data.seat !== data.orgName ? ' of ' + data.seat : '');
    $('hs-hold-name').textContent = data.orgName || data.orgId || '—';
    const rune = $('hs-crest-rune');
    if (rune) rune.textContent = KIND_RUNES[kind.toLowerCase()] || 'ᛟ';
    const lineage = [];
    if (Array.isArray(data.answersTo) && data.answersTo.length) lineage.push('Answers to ' + data.answersTo[0]);
    if (Array.isArray(data.vassals) && data.vassals.length) lineage.push('Holds sway over ' + data.vassals.join(', '));
    if (data.upkeep) lineage.push(String(data.upkeep));
    const lineageEl = $('hs-lineage');
    if (lineageEl) lineageEl.textContent = lineage.join(' · ');
    $('hs-your-rank').textContent = data.yourRank
      ? 'You stand as ' + data.yourRank
      : data.pledgedTo
        ? 'You are pledged to ' + data.pledgedTo + '. Leave it there to swear to this stone.'
        : (data.isStaff ? 'You walk here as staff' : 'You are not sworn to this stone');
    renderLeave(Boolean(data.yourRank));
    renderJoin(data);
    const titles = $('hs-titles');
    if (titles) {
      titles.innerHTML = '';
      for (const t of (Array.isArray(data.titles) ? data.titles : [])) titles.appendChild(el('span', 'hs-title-chip', t));
    }
    renderAllegiances(data.allegiances);
    renderRanks(data.ranks, data.yourRank);
    renderMembers(data);
    renderParcels(data);

    renderLaw(data.law);
    renderRule(data.law);
    renderForms(data);
    const manage = $('hs-manage');
    manage.classList.toggle('visible', Boolean(data.canManage));
    renderTabs(data);
  }

  function button(text, onClick) {
    const b = el('button', 'hs-btn', text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function input(type, placeholder, attrs) {
    const i = el(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') i.type = type;
    i.placeholder = placeholder;
    i.setAttribute('aria-label', placeholder);
    for (const k of Object.keys(attrs || {})) i.setAttribute(k, attrs[k]);
    return i;
  }

  function form(children, onSubmit, stack) {
    const f = el('form', 'hs-form' + (stack ? ' stack' : ''));
    for (const c of children) f.appendChild(c);
    f.addEventListener('submit', (event) => { event.preventDefault(); onSubmit(); });
    return f;
  }

  function select(options, label) {
    const s = el('select');
    s.setAttribute('aria-label', label);
    fillOptions(s, options, false);
    return s;
  }

  /** Click once to arm, again to do it. */
  function confirmButton(text, armedText, onConfirm) {
    let armed = false;
    const b = button(text, () => {
      if (!armed) { armed = true; b.textContent = armedText; return; }
      armed = false;
      b.textContent = text;
      onConfirm();
    });
    return b;
  }

  /** Laws, your bounty and duty for everyone; taxes, banishment and alliances for the Jarl and Steward. */
  function renderLaw(law) {
    const root = $('hs-law');
    if (!root) return;
    root.innerHTML = '';
    if (!law || !law.holdId) return;
    root.appendChild(el('div', 'hs-section-title', 'Laws of ' + law.holdName));
    if (law.laws && law.laws.length) {
      const list = el('ol', 'hs-laws');
      for (const line of law.laws) list.appendChild(el('li', null, line));
      root.appendChild(list);
    } else {
      root.appendChild(el('div', 'hs-empty', 'No laws are written here.'));
    }
    if (law.alliance) {
      root.appendChild(el('div', 'hs-law-note', 'Sworn to the ' + law.alliance.name + ': ' + law.alliance.holds.join(', ')));
    }
    if (law.youAreBanished) root.appendChild(el('div', 'hs-law-note warn', 'You are banished from ' + law.holdName + '.'));
    if (law.yourBounty > 0) {
      const row = el('div', 'hs-form');
      row.appendChild(el('div', 'hs-law-note warn', 'Your bounty here: ' + law.yourBounty + ' Septims.'));
      if (law.isHoldStone) row.appendChild(button('Pay bounty', () => execute('holdlaw.pay_bounty', {})));
      root.appendChild(row);
    }
    if (law.isGuard) {
      const row = el('div', 'hs-form');
      row.appendChild(el('div', 'hs-law-note', law.onDuty ? 'You are on duty.' : 'You are off duty.'));
      row.appendChild(button(law.onDuty ? 'Go off duty' : 'Go on duty', () => execute('holdlaw.duty', {})));
      root.appendChild(row);
    }
  }

  /** A folded group in the Rule tab; the summary line says what is inside at a glance. */
  function fold(root, title, summary, open) {
    const d = el('details', 'hs-fold');
    if (open) d.open = true;
    const head = el('summary');
    head.appendChild(el('span', 'hs-fold-title', title));
    if (summary) head.appendChild(el('span', 'hs-fold-sum', summary));
    d.appendChild(head);
    const body = el('div', 'hs-fold-body');
    d.appendChild(body);
    root.appendChild(d);
    return body;
  }

  /** The Jarl and Steward: taxes, laws, banishment, death sentences and alliances, each folded. */
  function renderRule(law) {
    const top = $('hs-rule');
    if (!top) return;
    const wasOpen = {};
    for (const d of top.querySelectorAll ? top.querySelectorAll('details') : []) {
      const t = d.querySelector('.hs-fold-title');
      if (t) wasOpen[t.textContent] = d.open;
    }
    top.innerHTML = '';
    if (!law || !law.canGovern) return;
    const isOpen = (title, dflt) => (title in wasOpen ? wasOpen[title] : dflt);

    let root = fold(top, 'Taxes and laws', 'Tax ' + (law.taxPercent || 0) + '% · treasury ' + (law.treasury || 0) + ' Septims', isOpen('Taxes and laws', false));
    const tax = input('number', 'Tax %', { min: 0, max: 35, step: 1 });
    tax.value = law.taxPercent != null ? String(law.taxPercent) : '';
    root.appendChild(form([
      el('div', 'hs-law-note', 'Market tax (treasury ' + (law.treasury || 0) + ' Septims)'),
      tax,
      Object.assign(el('button', 'hs-btn', 'Set tax'), { type: 'submit' })
    ], () => execute('holdlaw.set_tax', { percent: parseInt(tax.value, 10) || 0 })));

    const laws = input('textarea', 'One law per line', { maxlength: 3000 });
    laws.value = (law.laws || []).join('\n');
    root.appendChild(form([laws, Object.assign(el('button', 'hs-btn', 'Save laws'), { type: 'submit' })],
      () => execute('holdlaw.set_laws', { laws: laws.value }), true));

    const banishedCount = (law.banished || []).length;
    root = fold(top, 'Banish and pardon', banishedCount ? banishedCount + ' banished' : '', isOpen('Banish and pardon', false));
    const who = input('number', 'Player #', { min: 1, max: 5000 });
    const why = input('text', 'Reason', { maxlength: 200 });
    root.appendChild(form([who, why, Object.assign(el('button', 'hs-btn', 'Banish'), { type: 'submit' })], () => {
      const player = parseInt(who.value, 10);
      if (player) execute('holdlaw.banish', { player, reason: why.value.trim() });
    }));
    const pardonWho = input('number', 'Player #', { min: 1, max: 5000 });
    root.appendChild(form([pardonWho, Object.assign(el('button', 'hs-btn', 'Pardon bounty'), { type: 'submit' })], () => {
      const player = parseInt(pardonWho.value, 10);
      if (player) execute('holdlaw.pardon', { player });
    }));
    if (law.banished && law.banished.length) {
      const list = el('div', 'hs-list');
      for (const b of law.banished) {
        const row = el('div', 'hs-row');
        row.appendChild(el('span', 'hs-row-name', b.name + (b.number ? ' #' + b.number : '')));
        if (b.number) row.appendChild(button('Lift', () => execute('holdlaw.unbanish', { player: b.number })));
        list.appendChild(row);
      }
      root.appendChild(el('div', 'hs-law-note', 'Banished'));
      root.appendChild(list);
    }

    if (law.isJarl) {
      const condemned = (law.condemned || []).length;
      const deathRoot = fold(top, 'Death sentences', condemned ? condemned + ' condemned' : '', isOpen('Death sentences', false));
      root = deathRoot;
      root.appendChild(el('div', 'hs-law-note', 'A guard carries it out at an executioner\'s block. The character dies for good.'));
      const doomed = input('number', 'Player #', { min: 1, max: 5000 });
      const crime = input('text', 'The crime', { maxlength: 200 });
      root.appendChild(form([doomed, crime, Object.assign(el('button', 'hs-btn', 'Sentence to death'), { type: 'submit' })], () => {
        const player = parseInt(doomed.value, 10);
        if (player) execute('holdlaw.sentence_death', { player, reason: crime.value.trim() });
      }));
      if (law.condemned && law.condemned.length) {
        const list = el('div', 'hs-list');
        for (const c of law.condemned) {
          const row = el('div', 'hs-row');
          row.appendChild(el('span', 'hs-row-name', c.name + (c.number ? ' #' + c.number : '') + ': ' + c.reason));
          if (c.number) row.appendChild(button('Lift', () => execute('holdlaw.commute', { player: c.number })));
          list.appendChild(row);
        }
        root.appendChild(list);
      }
    }

    const pending = (law.invitesIn || []).length;
    root = fold(top, 'Alliance', law.alliance ? law.alliance.name : pending ? pending + ' offer(s) waiting' : 'none',
      isOpen('Alliance', pending > 0));
    for (const inv of law.invitesIn || []) {
      const row = el('div', 'hs-form');
      row.appendChild(el('div', 'hs-law-note', inv.fromName + ' offers a place in the ' + inv.name + '.'));
      row.appendChild(button('Accept', () => execute('holdlaw.ally_accept', { from: inv.from })));
      row.appendChild(button('Decline', () => execute('holdlaw.ally_decline', { from: inv.from })));
      root.appendChild(row);
    }
    for (const inv of law.invitesOut || []) {
      root.appendChild(el('div', 'hs-law-note', 'Waiting on ' + inv.toName + ' to answer the ' + inv.name + '.'));
    }
    if (law.otherHolds && law.otherHolds.length) {
      const hold = select(law.otherHolds.map((h) => [h.id, h.name]), 'Hold');
      const parts = [hold];
      let name = null;
      if (!law.alliance) {
        name = input('text', 'Alliance name', { maxlength: 48 });
        parts.push(name);
      }
      parts.push(Object.assign(el('button', 'hs-btn', law.alliance ? 'Invite' : 'Offer alliance'), { type: 'submit' }));
      root.appendChild(form(parts, () => {
        execute('holdlaw.ally_propose', { hold: hold.value, name: name ? name.value.trim() : '' });
      }));
    }
    if (law.alliance) {
      const rename = input('text', 'New alliance name', { maxlength: 48 });
      root.appendChild(form([rename, Object.assign(el('button', 'hs-btn', 'Rename'), { type: 'submit' }),
        confirmButton('Leave alliance', 'Click again to leave', () => execute('holdlaw.ally_leave', { confirm: true }))],
      () => { if (rename.value.trim()) execute('holdlaw.ally_rename', { name: rename.value.trim() }); }));
    }
    if (!law.jailSet) top.appendChild(el('div', 'hs-hint', 'No jail is set for this hold yet; ask staff to set one.'));
  }

  function submitRank(event) {
    event.preventDefault();
    const member = $('hs-rank-member');
    const picked = member && member.value !== OTHER_PLAYER ? member.value : $('hs-rank-player').value;
    const player = parseInt(picked, 10);
    const rank = String($('hs-rank-key').value || '').trim();
    if (!player || !rank) return;
    execute('holdstone.set_rank', { player, rank });
  }

  function submitParcel(event) {
    event.preventDefault();
    const name = $('hs-parcel-name').value.trim();
    const keyholder = parseInt($('hs-parcel-keyholder').value, 10) || 0;
    if (!name) return;
    execute('holdstone.create_parcel', { name, keyholder });
    $('hs-parcel-name').value = '';
    $('hs-parcel-keyholder').value = '';
  }

  function open(data) {
    render(normalizePayload(data));
    state.open = true;
    $('holdstone-panel').classList.add('open');
    $('holdstone-panel').setAttribute('aria-hidden', 'false');
    // The server gives the menu the mouse once it is drawn.
    sendUiEvent('holdstone:shown', {});
  }

  function update(data) {
    if (!state.open) return;
    render(normalizePayload(data));
  }

  function close() {
    state.open = false;
    $('holdstone-panel').classList.remove('open');
    $('holdstone-panel').setAttribute('aria-hidden', 'true');
    sendUiEvent('holdstone:close', {});
  }

  function isOpen() {
    return state.open;
  }

  document.addEventListener('DOMContentLoaded', () => {
    const closeBtn = $('hs-close');
    if (closeBtn) closeBtn.onclick = close;
    const tabs = document.querySelectorAll ? document.querySelectorAll('#holdstone-panel [data-hs-tab]') : [];
    for (const t of tabs) t.addEventListener('click', () => showTab(t.getAttribute('data-hs-tab')));
    const rankForm = $('hs-rank-form');
    if (rankForm) {
      rankForm.addEventListener('submit', submitRank);
      const number = $('hs-rank-player');
      if (number && !$('hs-rank-member')) {
        const member = el('select');
        member.id = 'hs-rank-member';
        member.setAttribute('aria-label', 'Member');
        member.addEventListener('change', syncPlayerField);
        number.parentNode.insertBefore(member, number);
      }
    }
    const parcelForm = $('hs-parcel-form');
    if (parcelForm) parcelForm.addEventListener('submit', submitParcel);
    const ladderForm = $('hs-ladder-form');
    if (ladderForm) ladderForm.addEventListener('submit', submitLadderRename);
    const ladderRemove = $('hs-ladder-remove');
    if (ladderRemove) ladderRemove.addEventListener('click', removeLadderRank);
    const ladderRank = $('hs-ladder-rank');
    if (ladderRank) ladderRank.addEventListener('change', () => { removeArmed = null; ladderRemove.textContent = 'Remove rank'; syncLadderButtons(); });
    const onRank = (id, act) => { const b = $(id); if (b) b.addEventListener('click', () => { if (ladderRank.value) act(ladderRank.value); }); };
    onRank('hs-ladder-up', (rank) => execute('holdstone.move_rank', { rank, direction: 'up' }));
    onRank('hs-ladder-down', (rank) => execute('holdstone.move_rank', { rank, direction: 'down' }));
    onRank('hs-ladder-leads', (rank) => {
      const now = ((state.data && state.data.ranks) || []).find((r) => r.key === rank);
      execute('holdstone.rank_leads', { rank, leads: !(now && now.isLeader) });
    });
    const ladderAdd = $('hs-ladder-add-form');
    if (ladderAdd) ladderAdd.addEventListener('submit', submitLadderAdd);
  });

  window.HoldstonePanel = { open, update, close, isOpen };
})();
