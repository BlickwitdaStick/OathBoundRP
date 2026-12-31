/**
 * admin-panel.js — F8 staff panel (page side)
 *
 * Tabs: Characters | Items | Creatures | Players | Holdstones | Wildlife | MOD. The server
 * (skymp/gamemode/admin-panel-service.js) is the authority: it decides who is
 * staff, what each role may do, and checks it again on every action. This
 * file only draws what it is sent and turns clicks into `admin:*` UI events.
 * Buttons a role cannot use are hidden as a courtesy, never as security.
 *
 * Server → page: `window.handleAdminPanelData({ channels, sentAt })`, from the
 * `adminPanelData` property. Channels: meta, characters, players, items,
 * creatures, spawned, holdstones, result.
 *
 * Depends on globals from index.html: `sendUiEvent`, `normalizePayload`.
 * Loaded after player-panel.js (reuses its .pp-* styles).
 */

(function () {
  'use strict';

  const ITEM_TYPES = [
    ['', 'All items'], ['WEAP', 'Weapons'], ['ARMO', 'Armor & clothing'], ['MISC', 'Misc'],
    ['ALCH', 'Potions & food'], ['AMMO', 'Arrows & bolts'], ['BOOK', 'Books'], ['INGR', 'Ingredients'],
    ['KEYM', 'Keys'], ['SLGM', 'Soul gems'], ['SCRL', 'Scrolls'], ['LIGH', 'Torches']
  ];
  const TYPE_LABELS = Object.fromEntries(ITEM_TYPES.filter(([k]) => k));
  TYPE_LABELS.NPC_ = 'NPC';
  const SEARCH_DEBOUNCE_MS = 250;
  const DEFAULT_KEY = 66; // F8

  const st = {
    open: false,
    tab: 'characters',
    lastSentAt: null,
    lastOpenSeq: null,
    lastResultSeq: null,
    data: { meta: null, characters: null, players: null, items: null, creatures: null, spawned: null, holdstones: null, holdstoneCrafts: null, wildlife: null, repairs: null, rules: null },
    wlKind: 'all',           // wildlife map: all | prey | predator | outlaw | players
    wlZone: null,            // selected zone key
    hsOrg: null,             // selected organization id
    hsNewName: null,         // organization just created, selected once it arrives
    rpHold: null,            // repairs: selected hold id, or '_none' for unassigned sites
    hsQuery: '',
    hsPerkFor: null,         // rank key whose perk picker is open
    hsPerkQuery: '',
    hsCraftFor: null,        // rank key whose list of pieces is open
    hsCraftQuery: '',
    expanded: null,          // { kind: 'retire'|'gold'|'kick', id }
    selectedItem: null,
    selectedCreature: null,
    resultTimer: null,
    giveInFlight: null,      // timer while a give waits for the server's answer
    spawnInFlight: null,
    itemType: ''             // '' = all item types
  };

  const $ = (id) => document.getElementById(id);

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function send(type, data) {
    if (typeof sendUiEvent === 'function') sendUiEvent(type, data || {});
  }

  function can(what) {
    return Boolean(st.data.meta && st.data.meta.can && st.data.meta.can[what]);
  }

  function debounce(fn, ms) {
    let t = null;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  }

  // ── open / close ─────────────────────────────────────────────────────────
  function openShell() {
    st.open = true;
    $('admin-panel').classList.add('open');
    render();
  }

  function openAdminPanel() {
    openShell();
    send('admin:open');
  }

  function closeAdminPanel() {
    if (!st.open) return;
    st.open = false;
    st.expanded = null;
    $('admin-panel').classList.remove('open');
    send('admin:close');
  }

  function switchTab(tab) {
    st.tab = tab;
    st.expanded = null;
    for (const btn of document.querySelectorAll('#admin-panel .pp-tab')) {
      btn.classList.toggle('active', btn.dataset.adminTab === tab);
    }
    for (const section of document.querySelectorAll('#admin-panel .pp-section')) {
      section.classList.toggle('active', section.id === `ap-section-${tab}`);
    }
    if (tab === 'players' || tab === 'mod') send('admin:players:refresh');
    if (tab === 'items' && !st.data.items) searchItems();
    if (tab === 'creatures' && !st.data.creatures) searchCreatures();
    if (tab === 'holdstones') send('admin:holdstones:refresh');
    if (tab === 'wildlife') send('admin:wildlife:refresh');
    if (tab === 'repairs') send('admin:repairs:refresh');
    if (tab === 'rules' && window.AdminRulesTab) window.AdminRulesTab.search();
    render();
  }

  // ── result banner ────────────────────────────────────────────────────────
  function showResult(ok, message) {
    const el = $('ap-result');
    if (!el) return;
    el.textContent = message || (ok ? 'Done.' : 'Failed.');
    el.className = `ap-result show ${ok ? 'ok' : 'err'}`;
    clearTimeout(st.resultTimer);
    st.resultTimer = setTimeout(() => { el.className = 'ap-result'; }, ok ? 4000 : 8000);
  }

  // ── searches ─────────────────────────────────────────────────────────────
  function searchCharacters() {
    send('admin:characters:search', {
      query: $('ap-char-query').value,
      includeRetired: $('ap-char-retired').checked
    });
  }

  function searchItems(offset) {
    send('admin:items:search', { query: $('ap-item-query').value, type: st.itemType || undefined, offset: Number(offset) || 0 });
  }

  function searchCreatures(offset) {
    send('admin:creatures:search', { query: $('ap-creature-query').value, offset: Number(offset) || 0 });
  }

  function renderTypeChips() {
    const el = $('ap-item-types');
    el.innerHTML = ITEM_TYPES.map(([v, l]) =>
      `<button type="button" class="ap-type${v === st.itemType ? ' active' : ''}" data-type="${v}">${esc(l)}</button>`).join('');
    for (const btn of el.querySelectorAll('[data-type]')) {
      btn.addEventListener('click', () => {
        st.itemType = btn.dataset.type;
        st.selectedItem = null;
        renderTypeChips();
        searchItems(0);
      });
    }
  }

  /** "1–50 of 4,860" with Previous/Next; asks the server for the other page. */
  function renderPager(el, data, onPage) {
    if (!data || !data.total || data.total <= data.pageSize) { el.innerHTML = ''; return; }
    const from = data.offset + 1;
    const to = Math.min(data.offset + data.pageSize, data.total);
    const fmt = (n) => Number(n).toLocaleString('en-US');
    el.innerHTML = `
      <button type="button" class="ap-btn" data-page="prev" ${data.offset <= 0 ? 'disabled' : ''}>‹ Previous</button>
      <span>${fmt(from)}–${fmt(to)} of ${fmt(data.total)}</span>
      <button type="button" class="ap-btn" data-page="next" ${to >= data.total ? 'disabled' : ''}>Next ›</button>`;
    el.querySelector('[data-page="prev"]').addEventListener('click', () => onPage(Math.max(0, data.offset - data.pageSize)));
    el.querySelector('[data-page="next"]').addEventListener('click', () => onPage(data.offset + data.pageSize));
  }

  function scrollBodyTop() {
    const body = document.querySelector('#admin-panel .pp-body');
    if (body) body.scrollTop = 0;
  }

  // ── rendering ────────────────────────────────────────────────────────────
  function render() {
    renderHeader();
    if (st.tab === 'characters') renderCharacters();
    else if (st.tab === 'items') renderItems();
    else if (st.tab === 'creatures') renderCreatures();
    else if (st.tab === 'players') renderPlayers();
    else if (st.tab === 'mod') renderMod();
    else if (st.tab === 'holdstones') renderHoldstones();
    else if (st.tab === 'wildlife') renderWildlife();
    else if (st.tab === 'repairs') renderRepairs();
    else if (st.tab === 'rules' && window.AdminRulesTab) window.AdminRulesTab.render(st.data.rules);
  }

  function renderHeader() {
    const meta = st.data.meta;
    const hsTab = $('ap-tab-holdstones');
    if (hsTab) hsTab.style.display = can('holdstones') ? '' : 'none';
    const rpTab = $('ap-tab-repairs');
    if (rpTab) rpTab.style.display = can('repairs') ? '' : 'none';
    const wlTab = $('ap-tab-wildlife');
    if (wlTab) wlTab.style.display = can('wildlife') ? '' : 'none';
    const ruTab = $('ap-tab-rules');
    if (ruTab) ruTab.style.display = can('itemRules') ? '' : 'none';
    const role = $('ap-role');
    if (role) role.textContent = meta && meta.role ? meta.role : '…';
  }

  function waiting(el) {
    el.innerHTML = '<div class="pp-empty">Waiting for the server…</div>';
  }

  function inlineForm(kind, id, placeholder, buttonLabel, buttonClass, inputType) {
    if (!st.expanded || st.expanded.kind !== kind || st.expanded.id !== id) return '';
    return `
      <div class="ap-inline" data-inline="${esc(kind)}">
        <input class="ap-input grow" data-inline-input type="${inputType || 'text'}" maxlength="500" placeholder="${esc(placeholder)}">
        <button type="button" class="ap-btn ${buttonClass}" data-inline-confirm>${esc(buttonLabel)}</button>
        <button type="button" class="ap-btn" data-inline-cancel>Cancel</button>
      </div>`;
  }

  function wireInline(container, onConfirm) {
    const form = container.querySelector('[data-inline]');
    if (!form) return;
    const input = form.querySelector('[data-inline-input]');
    const confirm = () => onConfirm(input.value);
    form.querySelector('[data-inline-confirm]').addEventListener('click', confirm);
    form.querySelector('[data-inline-cancel]').addEventListener('click', () => { st.expanded = null; render(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); confirm(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); st.expanded = null; render(); }
    });
    setTimeout(() => input.focus(), 0);
  }

  function toggleExpanded(kind, id) {
    st.expanded = st.expanded && st.expanded.kind === kind && st.expanded.id === id ? null : { kind, id };
    render();
  }

  // Characters
  function renderCharacters() {
    const list = $('ap-char-list');
    const data = st.data.characters;
    if (!data) return waiting(list);
    if (!data.characters.length) {
      list.innerHTML = '<div class="pp-empty">No characters match.</div>';
      return;
    }
    const retireAllowed = can('retire');
    list.innerHTML = data.characters.map((c) => `
      <div class="ap-item">
        <span class="ap-num">${c.number ? `#${c.number}` : '—'}</span>
        <div class="ap-main">
          <div class="ap-name">${esc(c.name || '(no name)')}</div>
          <div class="ap-sub">Account ${esc(c.accountName ? `${c.accountName} ` : '')}(id ${esc(c.accountId)}) · character ${esc(c.characterId)}</div>
        </div>
        ${c.online ? '<span class="ap-chip online">Online</span>' : ''}
        <span class="ap-chip${c.status === 'retired' ? ' retired' : ''}">${esc(c.status)}</span>
        <div class="ap-actions">
          ${retireAllowed && c.status !== 'retired' ? `<button type="button" class="ap-btn danger" data-retire="${esc(c.characterId)}">Retire</button>` : ''}
        </div>
      </div>
      ${inlineForm('retire', c.characterId, `Reason for retiring ${c.name} (required, shown to the player)`, 'Retire permanently', 'danger')}
    `).join('') + (data.more ? '<div class="pp-empty">Showing the first 100. Narrow the search to see more.</div>' : '');

    for (const btn of list.querySelectorAll('[data-retire]')) {
      btn.addEventListener('click', () => toggleExpanded('retire', Number(btn.dataset.retire)));
    }
    wireInline(list, (reason) => {
      if (!reason.trim()) return showResult(false, 'A reason is required to retire a character.');
      send('admin:characters:retire', {
        characterId: st.expanded.id,
        reason,
        list: { query: $('ap-char-query').value, includeRetired: $('ap-char-retired').checked }
      });
      st.expanded = null;
      render();
    });
  }

  function indexNotice(data) {
    const meta = st.data.meta;
    if (data && data.note) return `<div class="ap-notice">${esc(data.note)}</div>`;
    if (meta && meta.index && meta.index.status === 'building') {
      return '<div class="ap-notice">Reading the game plugins for the first time… search will be ready in a moment.</div>';
    }
    return '';
  }

  function recordRows(results, selected, attr) {
    if (!results.length) return '<div class="pp-empty">Nothing found.</div>';
    return results.map((r) => `
      <div class="ap-item${selected && selected.baseId === r.baseId ? ' selected' : ''}" data-${attr}="${esc(r.baseId)}" style="cursor:pointer">
        <div class="ap-main">
          <div class="ap-name">${esc(r.name)}</div>
          <div class="ap-sub">${esc(r.editorId || '')} · ${esc(r.idHex)}${r.plugin ? ` · ${esc(r.plugin)}` : ''}</div>
        </div>
        <span class="ap-chip">${esc(TYPE_LABELS[r.type] || r.type)}</span>
      </div>`).join('');
  }

  // Items
  function renderItems() {
    const list = $('ap-item-list');
    const bar = $('ap-item-bar');
    const data = st.data.items;
    if (!can('giveItem')) {
      list.innerHTML = '<div class="ap-notice">Your staff role cannot give items (admin or owner only).</div>';
      bar.style.display = 'none';
      return;
    }
    if (!data) { waiting(list); bar.style.display = 'none'; $('ap-item-pager').innerHTML = ''; return; }
    list.innerHTML = indexNotice(data) + recordRows(data.results, st.selectedItem, 'item');
    renderPager($('ap-item-pager'), data, (offset) => { scrollBodyTop(); searchItems(offset); });
    for (const row of list.querySelectorAll('[data-item]')) {
      row.addEventListener('click', () => {
        st.selectedItem = data.results.find((r) => String(r.baseId) === row.dataset.item) || null;
        renderItems();
      });
    }
    bar.style.display = st.selectedItem ? 'flex' : 'none';
    if (st.selectedItem) $('ap-item-selected').textContent = st.selectedItem.name;
  }

  // Creatures
  function renderCreatures() {
    const list = $('ap-creature-list');
    const bar = $('ap-creature-bar');
    const spawnedEl = $('ap-spawned');
    const meta = st.data.meta;
    const data = st.data.creatures;
    if (!can('spawnNpc')) {
      list.innerHTML = '<div class="ap-notice">Your staff role cannot spawn creatures (admin or owner only).</div>';
      bar.style.display = 'none';
      spawnedEl.innerHTML = '';
      return;
    }
    const unavailable = meta && meta.npcSpawn && !meta.npcSpawn.available
      ? `<div class="ap-notice">${esc(meta.npcSpawn.reason)}</div>` : '';
    if (!data) {
      list.innerHTML = `${unavailable}<div class="pp-empty">Waiting for the server…</div>`;
      bar.style.display = 'none';
      $('ap-creature-pager').innerHTML = '';
    }
    else {
      list.innerHTML = unavailable + indexNotice(data) + recordRows(data.results, st.selectedCreature, 'creature');
      renderPager($('ap-creature-pager'), data, (offset) => { scrollBodyTop(); searchCreatures(offset); });
      for (const row of list.querySelectorAll('[data-creature]')) {
        row.addEventListener('click', () => {
          st.selectedCreature = data.results.find((r) => String(r.baseId) === row.dataset.creature) || null;
          renderCreatures();
        });
      }
      bar.style.display = st.selectedCreature ? 'flex' : 'none';
      if (st.selectedCreature) $('ap-creature-selected').textContent = st.selectedCreature.name;
      $('ap-creature-spawn').disabled = Boolean(st.spawnInFlight || (meta && meta.npcSpawn && !meta.npcSpawn.available));
    }

    const spawned = st.data.spawned && st.data.spawned.list ? st.data.spawned.list : [];
    const near = (st.data.spawned && st.data.spawned.near) || [];
    const way = (w) => (!w || w.metres > 5000 ? 'far away' : `${w.metres} m away${Math.abs(w.above) >= 3 ? `, ${Math.abs(w.above)} m ${w.above > 0 ? 'above' : 'below'} you` : ''}`);
    spawnedEl.innerHTML = (spawned.length ? `
      <div class="pp-h">Spawned from this panel</div>
      ${spawned.map((s) => `
        <div class="ap-item">
          <div class="ap-main">
            <div class="ap-name">${esc(s.name || s.baseIdHex)}</div>
            <div class="ap-sub">${esc(way(s.way))} · ${esc(s.formIdHex)} · base ${esc(s.baseIdHex)}</div>
          </div>
          <div class="ap-actions"><button type="button" class="ap-btn danger" data-despawn="${esc(s.formId)}">Remove</button></div>
        </div>`).join('')}` : '') + (near.length ? `
      <div class="pp-h">Other creatures around you</div>
      ${near.map((s) => `
        <div class="ap-item">
          <div class="ap-main">
            <div class="ap-name">${esc(s.name || s.formIdHex)}${s.dead ? ' (dead)' : ''}</div>
            <div class="ap-sub">${esc(way(s.way))} · ${esc(s.formIdHex)}</div>
          </div>
          ${s.world && !s.dead ? `<div class="ap-actions"><button type="button" class="ap-btn" data-npc-home="${esc(s.formId)}">Send home</button></div>` : ''}
        </div>`).join('')}` : '');
    for (const btn of spawnedEl.querySelectorAll('[data-npc-home]')) {
      btn.addEventListener('click', () => send('admin:creatures:home', { formId: Number(btn.dataset.npcHome) }));
    }
    for (const btn of spawnedEl.querySelectorAll('[data-despawn]')) {
      btn.addEventListener('click', () => send('admin:creatures:despawn', { formId: Number(btn.dataset.despawn) }));
    }
  }

  // Players
  const ROLE_CHOICES = [['none', 'No role'], ['owner', 'Founder'], ['councilor', 'Councilor'], ['senior', 'Senior Staff'], ['admin', 'Staff / Jarl'], ['moderator', 'Moderator'], ['advisor', 'Advisor'], ['tester', 'Tester']];
  function renderPlayers() {
    const list = $('ap-player-list');
    const data = st.data.players;
    const bordersBtn = $('ap-borders');
    if (bordersBtn) {
      const open = !data || data.bordersOpen !== false;
      bordersBtn.hidden = !can('borders');
      bordersBtn.textContent = open ? 'Borders: open' : 'Borders: closed';
      bordersBtn.className = `ap-btn${open ? '' : ' danger'}`;
      bordersBtn.dataset.open = open ? '1' : '0';
    }
    if (!data) return waiting(list);
    if (!data.players.length) {
      list.innerHTML = '<div class="pp-empty">No one is online.</div>';
      return;
    }
    list.innerHTML = data.players.map((p) => {
      const id = p.number;
      const actions = id ? [
        can('teleport') ? `<button type="button" class="ap-btn" data-act="goto" data-n="${id}">Go to</button>` : '',
        can('teleport') ? `<button type="button" class="ap-btn" data-act="bring" data-n="${id}">Bring here</button>` : '',
        can('setGold') ? `<button type="button" class="ap-btn" data-act="gold" data-n="${id}">Set gold</button>` : '',
        can('citizenship') && p.citizen !== null ? `<button type="button" class="ap-btn${p.citizen ? ' primary' : ''}" data-act="citizen" data-on="${p.citizen ? '0' : '1'}" data-n="${id}">${p.citizen ? 'Citizen' : 'Grant citizenship'}</button>` : '',
        can('roles') ? `<select class="ap-input" data-role-n="${id}" aria-label="Server role">${ROLE_CHOICES.map(([v, t]) => `<option value="${v}"${(p.staffRole || 'none') === v ? ' selected' : ''}>${t}</option>`).join('')}</select>` : '',
        can('kick') ? `<button type="button" class="ap-btn danger" data-act="kick" data-n="${id}">Kick</button>` : ''
      ].join('') : '<span class="ap-sub">No number yet</span>';
      return `
        <div class="ap-item">
          <span class="ap-num">${id ? `#${id}` : '—'}</span>
          <div class="ap-main">
            <div class="ap-name">${esc(p.name)}</div>
            <div class="ap-sub">character ${esc(p.characterId)} · account ${esc(p.accountId)}</div>
          </div>
          ${p.staffRole ? `<span class="ap-chip retired">${esc(p.staffRole)}</span>` : ''}
          <div class="ap-actions">${actions}</div>
        </div>
        ${inlineForm('gold', id, 'New gold amount (whole number)', 'Set gold', 'primary', 'number')}
        ${inlineForm('kick', id, 'Reason (required, shown to the player)', 'Kick', 'danger')}`;
    }).join('');

    for (const btn of list.querySelectorAll('[data-act]')) {
      btn.addEventListener('click', () => {
        const n = Number(btn.dataset.n);
        const act = btn.dataset.act;
        if (act === 'goto') send('admin:players:goto', { number: n });
        else if (act === 'bring') send('admin:players:bring', { number: n });
        else if (act === 'citizen') send('admin:players:citizen', { number: n, on: btn.dataset.on === '1' });
        else toggleExpanded(act, n);
      });
    }
    for (const sel of list.querySelectorAll('[data-role-n]')) {
      sel.addEventListener('change', () => send('admin:players:role', { number: Number(sel.dataset.roleN), role: sel.value }));
    }
    wireInline(list, (value) => {
      const { kind, id } = st.expanded;
      if (kind === 'gold') {
        const amount = Number(value);
        if (!Number.isInteger(amount) || amount < 0) return showResult(false, 'Gold must be a whole number, 0 or more.');
        send('admin:players:setgold', { number: id, amount });
      } else if (kind === 'kick') {
        if (!value.trim()) return showResult(false, 'A reason is required to kick.');
        send('admin:players:kick', { number: id, reason: value });
      }
      st.expanded = null;
      render();
    });
  }

  // MOD: staff powers
  function renderMod() {
    const list = $('ap-mod-list');
    if (!can('god')) {
      list.innerHTML = '<div class="ap-notice">Your staff role cannot use MOD powers.</div>';
      return;
    }
    const data = st.data.players;
    if (!data) return waiting(list);
    if (!data.players.length) {
      list.innerHTML = '<div class="pp-empty">No one is online.</div>';
      return;
    }
    list.innerHTML = data.players.map((p) => `
      <div class="ap-item">
        <span class="ap-num">${p.number ? `#${p.number}` : '—'}</span>
        <div class="ap-main">
          <div class="ap-name">${esc(p.name)}</div>
          <div class="ap-sub">character ${esc(p.characterId)} · account ${esc(p.accountId)}</div>
        </div>
        <div class="ap-actions">${p.number
          ? `<button type="button" class="ap-btn${p.god ? ' primary' : ''}" data-god="${p.number}">${p.god ? 'God mode: on' : 'God mode'}</button>`
          : '<span class="ap-sub">No number yet</span>'}</div>
      </div>`).join('');
    for (const btn of list.querySelectorAll('[data-god]')) {
      btn.addEventListener('click', () => send('admin:players:god', { number: Number(btn.dataset.god) }));
    }
  }

  // Wildlife: hunting pressure per zone (gamemode/wildlife-service.js)
  const WL_KINDS = [['all', 'Everything'], ['prey', 'Prey'], ['predator', 'Predators'], ['outlaw', 'Outlaws'], ['players', 'Player time']];
  const WL_STATUS = { thriving: 'thriving', hunted: 'hunted', 'over-hunted': 'over-hunted', 'hunted out': 'hunted out' };

  function wlHeat(zone, kinds) {
    if (st.wlKind === 'players') return Math.min(2, (zone.kinds.players || 0) / 4);
    if (st.wlKind !== 'all') return (zone.kinds[st.wlKind] || 0) / kinds[st.wlKind].sustainable;
    return zone.heat;
  }

  function wlColor(heat) {
    if (heat <= 0) return 'transparent';
    if (st.wlKind === 'players') return `rgba(110, 170, 255, ${Math.min(0.85, 0.2 + heat * 0.35)})`;
    if (heat < 1) return `rgba(214, 170, 80, ${0.2 + heat * 0.4})`;
    if (heat < 2) return `rgba(220, 110, 50, ${0.55 + (heat - 1) * 0.25})`;
    return 'rgba(200, 40, 30, 0.9)';
  }

  function renderRepairs() {
    const chips = $('ap-rp-holds');
    const detail = $('ap-rp-detail');
    const list = $('ap-rp-sites');
    if (!can('repairs')) {
      chips.innerHTML = list.innerHTML = '';
      detail.innerHTML = '<div class="ap-notice">Your staff role cannot manage repairs (admin or owner only).</div>';
      return;
    }
    const data = st.data.repairs;
    if (!data) { chips.innerHTML = list.innerHTML = ''; return waiting(detail); }
    const unassigned = data.sites.filter((s) => !s.orgId).length;
    if (!st.rpHold || (st.rpHold !== '_none' && !data.holds.some((h) => h.orgId === st.rpHold))) st.rpHold = data.holds[0] ? data.holds[0].orgId : '_none';
    chips.innerHTML = data.holds.map((h) =>
      `<button type="button" class="ap-type${h.orgId === st.rpHold ? ' active' : ''}" data-rp-hold="${esc(h.orgId)}">${esc(h.name)} · ${h.condition}</button>`).join('')
      + `<button type="button" class="ap-type${st.rpHold === '_none' ? ' active' : ''}" data-rp-hold="_none">No hold · ${unassigned}</button>`;
    for (const b of chips.querySelectorAll('[data-rp-hold]')) b.addEventListener('click', () => { st.rpHold = b.dataset.rpHold; st.expanded = null; render(); });

    const notice = (data.stored === false ? '<div class="ap-notice">Not stored yet: run migration v55 on the database. Sites and upkeep are lost on restart until then.</div>' : '')
      + (data.ready === false ? '<div class="ap-notice">Still reading the repair sites from the plugins…</div>' : '');
    const hold = data.holds.find((h) => h.orgId === st.rpHold);
    if (hold) {
      const days = Math.max(0, Math.ceil((hold.nextTallyAt - Date.now()) / 86400000));
      const dues = hold.dues.map((d) => `<span class="ap-sub" style="margin-right:12px">${esc(d.name)} ${d.have}/${d.count}</span>`).join('');
      detail.innerHTML = `${notice}
        <div class="ap-item">
          <div class="ap-main">
            <div class="ap-name">${esc(hold.name)}${hold.closed ? ' · closed' : ''} · condition ${hold.condition}/100${hold.paused ? ' · upkeep paused' : ''}${hold.noJarl ? ' · no Jarl seated' : ''}</div>
            <div class="ap-sub">${hold.repaired}/${hold.sites} sites in repair · next tally in ${days} day(s) · lockbox: ${hold.lockbox ? esc(hold.lockbox) : 'none set'}</div>
            <div>${dues || '<span class="ap-sub">No upkeep is set (data/hold-upkeep.json).</span>'}</div>
            ${hold.lastResult ? `<div class="ap-sub">Last tally: ${esc(hold.lastResult)}</div>` : ''}
          </div>
          <div class="ap-actions">
            <button type="button" class="ap-btn" data-rp-act="condition">Set condition</button>
            <button type="button" class="ap-btn" data-rp-act="close">${hold.closed ? 'Open hold' : 'Close hold'}</button>
            <button type="button" class="ap-btn" data-rp-act="pause">${hold.paused ? 'Resume upkeep' : 'Pause upkeep'}</button>
            <button type="button" class="ap-btn" data-rp-act="tally">Tally now</button>
            <button type="button" class="ap-btn primary" data-rp-act="lockbox">Pick lockbox</button>
          </div>
        </div>
        ${inlineForm('rp-condition', hold.orgId, 'Condition, 0 to 100', 'Set', 'primary', 'number')}`;
      for (const b of detail.querySelectorAll('[data-rp-act]')) {
        b.addEventListener('click', () => {
          const act = b.dataset.rpAct;
          if (act === 'condition') { st.expanded = { kind: 'rp-condition', id: hold.orgId }; return render(); }
          if (act === 'close') return send('admin:repairs:close', { orgId: hold.orgId, closed: !hold.closed });
          if (act === 'pause') return send('admin:repairs:pause', { orgId: hold.orgId, paused: !hold.paused });
          if (act === 'tally') return send('admin:repairs:tally', { orgId: hold.orgId });
          if (act === 'lockbox') return send('admin:repairs:lockbox', { orgId: hold.orgId });
        });
      }
      wireInline(detail, (value) => {
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0 || n > 100) return showResult(false, 'Condition is a number from 0 to 100.');
        st.expanded = null;
        send('admin:repairs:condition', { orgId: hold.orgId, value: n });
      });
    } else {
      detail.innerHTML = `${notice}<div class="ap-sub">Sites that belong to no hold yet. Assign each one to its hold.</div>`;
    }

    const sites = data.sites.filter((s) => (st.rpHold === '_none' ? !s.orgId : s.orgId === st.rpHold));
    list.innerHTML = sites.length ? sites.map((s) => {
      const mats = s.materials.map((m) => `${esc(m.name)} ${m.have}/${m.need}`).join(', ');
      const tiers = [1, 2, 3].map((t) => `<button type="button" class="ap-btn${t === s.tier ? ' primary' : ''}" data-rp-tier="${t}" data-site="${s.id}">T${t}</button>`).join('');
      const assign = st.rpHold === '_none'
        ? data.holds.map((h) => `<button type="button" class="ap-btn" data-rp-assign="${esc(h.orgId)}" data-site="${s.id}">${esc(h.name)}</button>`).join('')
        : `<button type="button" class="ap-btn" data-rp-assign="" data-site="${s.id}">Unassign</button>`;
      return `
        <div class="ap-item">
          <span class="ap-num">${s.repaired ? 'Fixed' : 'Damaged'}</span>
          <div class="ap-main">
            <div class="ap-name">${esc(s.name)}</div>
            <div class="ap-sub">${esc(s.desc)}${s.pos ? ` · ${esc(s.pos.join(', '))}` : ''} · tier ${s.tier}${s.markers ? '' : ' · <b>no linked marker: nothing will change in the world</b>'}</div>
            ${s.repaired ? '' : `<div class="ap-sub">Materials: ${mats || 'none'} · work ${s.labour}/${s.labourNeeded}</div>`}
          </div>
          <div class="ap-actions">
            ${can('teleport') ? `<button type="button" class="ap-btn" data-rp-goto="${s.id}">Go to</button>` : ''}
            <button type="button" class="ap-btn" data-rp-state="${s.repaired ? 0 : 1}" data-site="${s.id}">${s.repaired ? 'Break' : 'Repair'}</button>
            <button type="button" class="ap-btn" data-rp-rename="${s.id}">Rename</button>
            ${tiers}${assign}
          </div>
        </div>
        ${inlineForm('rp-rename', s.id, 'Name shown to players, e.g. Collapsed house by the Blue Palace', 'Rename', 'primary')}`;
    }).join('') : '<div class="pp-empty">No repair sites here.</div>';
    for (const b of list.querySelectorAll('[data-rp-goto]')) b.addEventListener('click', () => send('admin:repairs:goto', { siteId: Number(b.dataset.rpGoto) }));
    for (const b of list.querySelectorAll('[data-rp-state]')) b.addEventListener('click', () => send('admin:repairs:site', { siteId: Number(b.dataset.site), repaired: b.dataset.rpState === '1' }));
    for (const b of list.querySelectorAll('[data-rp-tier]')) b.addEventListener('click', () => send('admin:repairs:site', { siteId: Number(b.dataset.site), tier: Number(b.dataset.rpTier) }));
    for (const b of list.querySelectorAll('[data-rp-assign]')) b.addEventListener('click', () => send('admin:repairs:site', { siteId: Number(b.dataset.site), orgId: b.dataset.rpAssign || null }));
    for (const b of list.querySelectorAll('[data-rp-rename]')) b.addEventListener('click', () => { st.expanded = { kind: 'rp-rename', id: Number(b.dataset.rpRename) }; render(); });
    const renaming = st.expanded && st.expanded.kind === 'rp-rename' ? st.expanded.id : null;
    if (renaming !== null) {
      wireInline(list, (value) => { st.expanded = null; send('admin:repairs:site', { siteId: renaming, name: value }); });
    }
  }

  function renderWildlife() {
    const kindsEl = $('ap-wl-kinds');
    const mapEl = $('ap-wl-map');
    const detail = $('ap-wl-detail');
    const list = $('ap-wl-list');
    if (!can('wildlife')) {
      kindsEl.innerHTML = mapEl.innerHTML = list.innerHTML = '';
      detail.innerHTML = '<div class="ap-notice">Your staff role cannot see the wildlife map (admin or owner only).</div>';
      return;
    }
    kindsEl.innerHTML = WL_KINDS.map(([k, label]) =>
      `<button type="button" class="ap-type${k === st.wlKind ? ' active' : ''}" data-wl-kind="${k}">${label}</button>`).join('');
    for (const b of kindsEl.querySelectorAll('[data-wl-kind]')) b.addEventListener('click', () => { st.wlKind = b.dataset.wlKind; render(); });
    const data = st.data.wildlife;
    if (!data) { mapEl.innerHTML = list.innerHTML = ''; return waiting(detail); }
    const notice = data.stored === false ? '<div class="ap-notice">Not stored yet: run migration v52 on the database. Pressure is lost on restart until then.</div>' : '';

    // The map: the worldspace with the most zones, one square per 4 x 4 cells.
    const byWorld = new Map();
    for (const z of data.zones) if (z.world) byWorld.set(z.world, (byWorld.get(z.world) || 0) + 1);
    const world = [...byWorld.entries()].sort((a, b) => b[1] - a[1]).map(([w]) => w)[0] || '3c:Skyrim.esm';
    const ext = data.zones.filter((z) => z.world === world);
    // Skyrim's own playable area, so the map keeps its shape with few zones.
    let x0 = -15; let x1 = 13; let y0 = -11; let y1 = 10;
    for (const z of ext) { x0 = Math.min(x0, z.gx); x1 = Math.max(x1, z.gx); y0 = Math.min(y0, z.gy); y1 = Math.max(y1, z.gy); }
    const at = new Map(ext.map((z) => [`${z.gx},${z.gy}`, z]));
    let cells = '';
    for (let gy = y1; gy >= y0; gy -= 1) {
      for (let gx = x0; gx <= x1; gx += 1) {
        const z = at.get(`${gx},${gy}`);
        const heat = z ? wlHeat(z, data.kinds) : 0;
        cells += z
          ? `<button type="button" class="ap-wl-cell${z.key === st.wlZone ? ' sel' : ''}" style="background:${wlColor(heat)}" data-wl-zone="${esc(z.key)}" title="${esc(z.label || z.key)}"></button>`
          : '<span class="ap-wl-cell"></span>';
      }
    }
    mapEl.innerHTML = `${notice}<div class="ap-wl-grid" style="grid-template-columns: repeat(${x1 - x0 + 1}, 1fr)">${cells}</div>
      <div class="ap-sub">North is up. Each square is 4 x 4 cells of ${esc(world)}. Amber: hunted. Orange: over-hunted, slower respawns. Red: hunted out.</div>`;

    const zones = st.wlKind === 'all' ? data.zones : data.zones.filter((z) => (z.kinds[st.wlKind] || 0) > 0);
    const sel = data.zones.find((z) => z.key === st.wlZone);
    detail.innerHTML = sel ? `
      <div class="ap-heading">${esc(sel.label || sel.key)}</div>
      <div class="ap-item">
        <div class="ap-main">
          <div class="ap-name">Prey ${WL_STATUS[sel.status.prey]} (${sel.kinds.prey}) · Predators ${WL_STATUS[sel.status.predator]} (${sel.kinds.predator}) · Outlaws ${WL_STATUS[sel.status.outlaw]} (${sel.kinds.outlaw})</div>
          <div class="ap-sub">Respawn time here: prey x${sel.respawn.prey}, predators x${sel.respawn.predator}, outlaws x${sel.respawn.outlaw} · ${sel.kinds.players} player hours lately</div>
        </div>
        <div class="ap-actions">
          ${can('teleport') && sel.pos ? `<button type="button" class="ap-btn" data-wl-goto="${esc(sel.key)}">Go to</button>` : ''}
          <button type="button" class="ap-btn danger" data-wl-reset="${esc(sel.key)}">Let it recover</button>
        </div>
      </div>` : '<div class="ap-sub">Pick a square or a zone below. Pressure fades by half every one and a half to three days.</div>';

    list.innerHTML = zones.slice(0, 60).map((z) => `
      <div class="ap-item${z.key === st.wlZone ? ' sel' : ''}" data-wl-zone="${esc(z.key)}">
        <span class="ap-num" style="background:${wlColor(wlHeat(z, data.kinds))}">${Math.round(wlHeat(z, data.kinds) * 100)}%</span>
        <div class="ap-main">
          <div class="ap-name">${esc(z.label || z.key)}</div>
          <div class="ap-sub">prey ${z.kinds.prey} · predators ${z.kinds.predator} · outlaws ${z.kinds.outlaw} · ${z.kinds.players} h of players</div>
        </div>
      </div>`).join('') || '<div class="pp-empty">Nothing hunted yet.</div>';

    for (const el of document.querySelectorAll('#ap-section-wildlife [data-wl-zone]')) {
      el.addEventListener('click', () => { st.wlZone = el.dataset.wlZone; render(); });
    }
    for (const b of detail.querySelectorAll('[data-wl-goto]')) b.addEventListener('click', () => send('admin:wildlife:goto', { zoneKey: b.dataset.wlGoto }));
    for (const b of detail.querySelectorAll('[data-wl-reset]')) b.addEventListener('click', () => send('admin:wildlife:reset', { zoneKey: b.dataset.wlReset }));
  }

  // Holdstones
  const KIND_NAMES = { hold: 'Hold', town: 'Town', faction: 'Faction', thanedom: 'Thanedom', council: 'Council', clan: 'Clan' };
  /** The stone each kind gets. */
  const STONE_NAMES = { hold: 'Hold/Thanedom Runestone', town: 'Hold/Thanedom Runestone', thanedom: 'Hold/Thanedom Runestone', faction: 'Faction Runestone', council: 'Faction Runestone', clan: 'Clan Runestone' };

  function renderHoldstones() {
    const chips = $('ap-hs-orgs');
    const detail = $('ap-hs-detail');
    if (!can('holdstones')) {
      chips.innerHTML = '';
      detail.innerHTML = '<div class="ap-notice">Your staff role cannot manage holdstones (admin or owner only).</div>';
      return;
    }
    const data = st.data.holdstones;
    if (!data) { chips.innerHTML = ''; return waiting(detail); }
    const q = st.hsQuery.trim().toLowerCase();
    const orgs = data.orgs.filter((o) => !q || o.name.toLowerCase().includes(q) || o.id.includes(q));
    if (st.hsNewName) {
      const made = data.orgs.find((o) => o.name.toLowerCase() === st.hsNewName.toLowerCase());
      if (made) { st.hsOrg = made.id; st.hsNewName = null; }
    }
    if (!st.hsOrg || !data.orgs.some((o) => o.id === st.hsOrg)) st.hsOrg = orgs[0] ? orgs[0].id : null;
    chips.innerHTML = orgs.map((o) =>
      `<button type="button" class="ap-type${o.id === st.hsOrg ? ' active' : ''}" data-hs-org="${esc(o.id)}">${esc(o.name)}</button>`).join('')
      || '<span class="ap-sub">No stone matches.</span>';
    for (const btn of chips.querySelectorAll('[data-hs-org]')) {
      btn.addEventListener('click', () => { st.hsOrg = btn.dataset.hsOrg; st.hsPerkFor = null; st.hsCraftFor = null; st.expanded = null; render(); });
    }
    const org = data.orgs.find((o) => o.id === st.hsOrg);
    if (!org) { detail.innerHTML = ''; return; }
    const id = org.id;
    const rankName = (key) => (org.ranks.find((r) => r.key === key) || {}).name || key;

    const placements = !data.placementsReady
      ? '<div class="ap-notice">Stone positions are not stored yet: run migration v51 on the database.</div>'
      : org.placements.length ? org.placements.map((p) => `
        <div class="ap-item">
          <span class="ap-num">${esc(p.formIdHex)}</span>
          <div class="ap-main">
            <div class="ap-name">${esc(p.pos.join(', '))}</div>
            <div class="ap-sub">${esc(p.cell)} · ${p.source === 'panel' ? 'placed from this panel' : 'placed in the Creation Kit'}</div>
          </div>
          <div class="ap-actions">
            ${can('teleport') ? `<button type="button" class="ap-btn" data-hs-goto="${p.formId}">Go to</button>` : ''}
            ${p.source === 'panel' ? `<button type="button" class="ap-btn danger" data-hs-remove="${p.formId}">Remove</button>` : ''}
          </div>
        </div>`).join('')
      : '<div class="pp-empty">No stone of this organization is placed in the plugins or from this panel.</div>';

    const signForm = (p, inside, value, placeholder) => `
            <div class="ap-inline">
              <input class="ap-input grow" data-hs-sign-input="${p.id}:${inside}" maxlength="48" placeholder="${placeholder}" value="${esc(value || '')}">
              <button type="button" class="ap-btn" data-hs-sign="${p.id}:${inside}">Set sign</button>
            </div>`;
    const parcelParts = (p) => `
            <div class="ap-sub ap-heading">Exterior doors (${p.exteriorDoors})</div>
            ${signForm(p, 0, p.sign, 'Sign on the exterior doors (empty = none)')}
            <div class="ap-sub ap-heading">Interior doors (${p.interiorDoors})</div>
            ${signForm(p, 1, p.interiorSign, 'Sign on interior doors outside any room (empty = none)')}
            ${p.rooms.map((r) => `
            <div class="ap-inline">
              <input class="ap-input grow" data-hs-room-input="${r.id}" maxlength="48" value="${esc(r.name)}" title="Room name, shown on its doors">
              <span class="ap-sub">${r.doors} door(s) · ${r.containers} container(s)${r.guests.length ? ` · ${r.guests.length} guest(s)` : ''}</span>
              <button type="button" class="ap-btn" data-hs-room-rename="${r.id}">Rename</button>
              <button type="button" class="ap-btn" data-hs-room-tool="${r.id}">Room tool</button>
              <button type="button" class="ap-btn danger" data-hs-room-delete="${r.id}">Remove</button>
            </div>`).join('')}
            <div class="ap-inline">
              <input class="ap-input grow" data-hs-newroom="${p.id}" maxlength="48" placeholder="New room name">
              <button type="button" class="ap-btn" data-hs-addroom="${p.id}">Add room</button>
            </div>
            <div class="ap-sub ap-heading">Containers (${p.containers})</div>
            <div class="ap-sub">Add or remove them with the parceling tool, or put them in a room with the room tool.</div>`;
    const todo = org.buildings || [];
    const everywhere = data.orgs.reduce((n, o) => n + (o.buildings || []).filter((b) => !b.parcel).length, 0);
    const fresh = todo.filter((b) => !b.parcel);
    const buildings = !everywhere && !todo.length ? '' : `
      <div class="ap-sub ap-heading">Buildings that are no parcel yet</div>
      <div class="ap-sub">Each is named after its interior and gets its doors and containers. What is locked now stays locked. A name with "fill in" is a parcel that misses some.</div>
      <div class="ap-chips">${todo.map((b) => `<button type="button" class="ap-type" data-hs-building="${esc(b.name)}" title="Exterior doors ${b.exteriorDoors} · Interior doors ${b.interiorDoors} · Containers ${b.containers}">${esc(b.name)}${b.parcel ? ' · fill in' : ''}</button>`).join('') || '<span class="ap-sub">None left here.</span>'}</div>
      <div class="ap-inline">
        ${fresh.length ? `<button type="button" class="ap-btn primary" data-hs-buildings="here">Make all ${fresh.length} of ${esc(org.name)}</button>` : ''}
        ${everywhere ? `<button type="button" class="ap-btn" data-hs-act="allbuildings" data-rank="all">Make all ${everywhere}, every city and town</button>` : ''}
      </div>
      ${inlineForm('allbuildings', `${id}:all`, `Type MAKE: ${everywhere} parcels in every city and town`, 'Make them', 'primary')}`;
    const parcels = (org.parcels || []).length ? org.parcels.map((p) => `
        <div class="ap-item">
          <span class="ap-num">#${p.id}</span>
          <div class="ap-main">
            <div class="ap-name">${esc(p.name)}</div>
            <div class="ap-sub">Exterior doors ${p.exteriorDoors} · Interior doors ${p.interiorDoors} · Containers ${p.containers}</div>
            <div class="ap-sub">${p.keyholders ? `${p.keyholders} keyholder(s)` : 'vacant'}${p.sign ? ` · sign "${esc(p.sign)}"` : ''}</div>
            <div class="ap-inline">
              ${(p.holders || []).length ? `<select class="ap-input" data-hs-owner="${p.id}" title="Owner (primary keyholder)">${p.holders.map((h) => `<option value="${h.characterId}"${h.characterId === p.ownerId ? ' selected' : ''}>${esc(h.name)}${h.characterId === p.ownerId ? ' (owner)' : ''}</option>`).join('')}</select>` : ''}
            </div>
            ${st.hsParcelOpen === p.id ? parcelParts(p) : ''}
          </div>
          <div class="ap-actions">
            <button type="button" class="ap-btn" data-hs-parcel="${p.id}">${st.hsParcelOpen === p.id ? 'Close' : 'Doors and rooms'}</button>
            <button type="button" class="ap-btn primary" data-hs-tool="${p.id}">Parceling tool</button>
          </div>
        </div>`).join('')
      : '<div class="pp-empty">No parcels yet.</div>';

    const ranks = [...org.ranks].sort((a, b) => b.position - a.position).map((r) => {
      const perks = r.perks.map((pk) => `<span class="ap-chip">${esc(pk)} <button type="button" class="ap-x" data-hs-perk-del="${esc(r.key)}" data-perk="${esc(pk)}" aria-label="Remove perk">×</button></span>`).join(' ');
      let picker = '';
      if (st.hsPerkFor === r.key) {
        const pq = st.hsPerkQuery.trim().toLowerCase();
        const options = (data.perks || []).filter((pk) => !r.perks.includes(pk) && (!pq || pk.toLowerCase().includes(pq))).slice(0, 40);
        picker = `
          <div class="ap-inline">
            <input class="ap-input grow" data-hs-perk-query type="search" maxlength="64" placeholder="Find a perk" value="${esc(st.hsPerkQuery)}">
            <button type="button" class="ap-btn" data-hs-perk-close>Done</button>
          </div>
          <div class="ap-chips">${options.map((pk) => `<button type="button" class="ap-type" data-hs-perk-add="${esc(r.key)}" data-perk="${esc(pk)}">${esc(pk)}</button>`).join('') || '<span class="ap-sub">No perk matches.</span>'}</div>`;
      }
      const crafts = r.crafts || [];
      if (st.hsCraftFor === r.key) {
        const found = st.data.holdstoneCrafts && st.data.holdstoneCrafts.query === st.hsCraftQuery.trim() ? st.data.holdstoneCrafts : null;
        const open = found ? found.results.filter((x) => !crafts.some((c) => c.desc === x.desc)) : [];
        const more = found && found.total > found.results.length ? `<span class="ap-sub">${found.total} match, the closest ${found.results.length} are shown.</span>` : '';
        picker += `
          <div class="ap-sub">Only ranks a piece is set for can make it. A piece set for no rank can be made by anyone with the skill.</div>
          <div class="ap-chips">${crafts.map((c) => `<span class="ap-chip">${esc(c.name)} <button type="button" class="ap-x" data-hs-craft-del="${esc(c.desc)}" data-rank="${esc(r.key)}" aria-label="Take away">×</button></span>`).join(' ') || '<span class="ap-sub">Nothing is set for this rank.</span>'}</div>
          <div class="ap-inline">
            <input class="ap-input grow" data-hs-craft-query type="search" maxlength="64" placeholder="Find armor, clothes or weapons, e.g. whiterun guard" value="${esc(st.hsCraftQuery)}">
            ${open.length > 1 ? `<button type="button" class="ap-btn primary" data-hs-craft-all="${esc(r.key)}">Add these ${open.length}</button>` : ''}
            <button type="button" class="ap-btn" data-hs-craft-close>Done</button>
          </div>
          <div class="ap-chips">${open.map((x) => `<button type="button" class="ap-type" title="${esc(x.editorId || x.desc)}" data-hs-craft-add="${esc(x.desc)}" data-rank="${esc(r.key)}">${esc(x.name)}</button>`).join('')}${!st.hsCraftQuery.trim() ? '' : !found ? '<span class="ap-sub">Searching…</span>' : open.length ? more : '<span class="ap-sub">Nothing more that a recipe makes matches.</span>'}</div>`;
      }
      return `
        <div class="ap-item">
          <span class="ap-num">${r.position}</span>
          <div class="ap-main">
            <div class="ap-name">${esc(r.name)} ${r.leader ? '<span class="ap-chip online">leader</span>' : ''}</div>
            <div class="ap-sub">${esc(r.key)} · grants: ${perks || 'no perks'}${crafts.length ? ` · makes ${crafts.length} piece(s)` : ''}</div>
          </div>
          <div class="ap-actions">
            <button type="button" class="ap-btn" data-hs-act="rename" data-rank="${esc(r.key)}">Rename</button>
            <button type="button" class="ap-btn" data-hs-leader="${esc(r.key)}" data-on="${r.leader ? 0 : 1}">${r.leader ? 'Not leader' : 'Make leader'}</button>
            <button type="button" class="ap-btn" data-hs-perks="${esc(r.key)}">Perks</button>
            <button type="button" class="ap-btn" data-hs-crafts="${esc(r.key)}">Crafting</button>
            <button type="button" class="ap-btn danger" data-hs-act="delrank" data-rank="${esc(r.key)}">Remove</button>
          </div>
        </div>
        ${inlineForm('rename', `${id}:${r.key}`, `New name for ${r.name}`, 'Rename', 'primary')}
        ${inlineForm('delrank', `${id}:${r.key}`, 'Type REMOVE: members at this rank lose their place', 'Remove rank', 'danger')}
        ${picker}`;
    }).join('');

    const rankButtons = (attr, value) => [...org.ranks].sort((a, b) => a.position - b.position)
      .map((r) => `<button type="button" class="ap-type" ${attr}="${esc(value)}" data-rank="${esc(r.key)}">${esc(r.name)}</button>`).join('');
    const members = org.members.length ? org.members.map((m) => `
      <div class="ap-item">
        <span class="ap-num">${m.number ? `#${m.number}` : '—'}</span>
        <div class="ap-main">
          <div class="ap-name">${esc(m.name)}</div>
          <div class="ap-sub">${esc(rankName(m.rankKey))}</div>
        </div>
        <div class="ap-actions">
          <button type="button" class="ap-btn" data-hs-act="setrank" data-cid="${m.characterId}">Change rank</button>
          <button type="button" class="ap-btn danger" data-hs-kick="${m.characterId}">Remove</button>
        </div>
      </div>
      ${st.expanded && st.expanded.kind === 'setrank' && st.expanded.id === `${id}:${m.characterId}`
        ? `<div class="ap-chips">${rankButtons('data-hs-member-cid', m.characterId)}</div>` : ''}`).join('')
      : '<div class="pp-empty">No one is on this stone.</div>';

    detail.innerHTML = `
      <div class="ap-toolbar">
        <div class="ap-main">
          <div class="ap-name">${esc(org.name)}</div>
          <div class="ap-sub">${esc(KIND_NAMES[org.kind] || org.kind)} · ${esc(org.id)}${org.stone ? ` · stone ${esc(org.stone)}` : ' · generic stone'}</div>
        </div>
        <button type="button" class="ap-btn primary" data-hs-place title="${esc(STONE_NAMES[org.kind] || '')}">Place stone here</button>
      </div>
      <div class="ap-inline">
        <input class="ap-input grow" id="ap-hs-rename" maxlength="64" placeholder="New name for ${esc(org.name)}">
        <button type="button" class="ap-btn" data-hs-rename>Rename</button>
        <button type="button" class="ap-btn danger" data-hs-act="delorg" data-rank="org">Delete this place</button>
      </div>
      ${inlineForm('delorg', `${id}:org`, `Type DELETE: ${org.name} goes with its stone, ranks, members and parcels`, 'Delete', 'danger')}
      <div class="ap-sub ap-heading">Where its stones stand</div>
      <div class="ap-list">${placements}</div>
      <div class="ap-sub ap-heading">Parcels</div>
      <div class="ap-list">${parcels}</div>
      <div class="ap-inline">
        <input class="ap-input grow" id="ap-hs-newparcel" maxlength="64" placeholder="New parcel name">
        <button type="button" class="ap-btn" data-hs-addparcel>Create parcel</button>
        <button type="button" class="ap-btn" data-hs-toolstop>Stop parceling tool</button>
      </div>
      ${buildings}
      <div class="ap-sub ap-heading">Ranks (highest first)</div>
      <div class="ap-list">${ranks || '<div class="pp-empty">No ranks.</div>'}</div>
      <div class="ap-inline">
        <input class="ap-input grow" id="ap-hs-newrank" maxlength="64" placeholder="New rank name">
        <input class="ap-input num" id="ap-hs-newpos" type="number" min="1" max="1000" placeholder="Position">
        <label class="ap-check"><input id="ap-hs-newleader" type="checkbox"> Leader</label>
        <button type="button" class="ap-btn" data-hs-addrank>Add rank</button>
      </div>
      <div class="ap-sub ap-heading">Members</div>
      <div class="ap-list">${members}</div>
      <div class="ap-inline">
        <input class="ap-input num" id="ap-hs-newmember" maxlength="8" placeholder="#number">
        <span class="ap-sub">at</span>
        <div class="ap-chips">${rankButtons('data-hs-add-member', id)}</div>
      </div>
      <div class="ap-sub ap-heading">New organization</div>
      <div class="ap-inline">
        <input class="ap-input grow" id="ap-hs-neworg" maxlength="64" placeholder="Name">
        <select class="ap-input" id="ap-hs-neworg-kind" title="Kind">${Object.entries(KIND_NAMES).map(([k, n]) => `<option value="${k}"${k === 'faction' ? ' selected' : ''}>${esc(n)} (${esc(STONE_NAMES[k])})</option>`).join('')}</select>
        <select class="ap-input" id="ap-hs-neworg-hold" title="Hold"><option value="">No hold</option>${(data.holds || []).map((h) => `<option value="${esc(h.id)}">${esc(h.name)}</option>`).join('')}</select>
        <select class="ap-input" id="ap-hs-neworg-parent" title="Answers to"><option value="">Answers to no one</option>${data.orgs.slice().sort((a, b) => a.name.localeCompare(b.name)).map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')}</select>
        <button type="button" class="ap-btn" data-hs-neworg>Create</button>
      </div>`;

    const q$ = (sel) => detail.querySelectorAll(sel);
    const place = detail.querySelector('[data-hs-place]');
    if (place) place.addEventListener('click', () => send('admin:holdstones:place', { orgId: id }));
    const rename = detail.querySelector('[data-hs-rename]');
    if (rename) rename.addEventListener('click', () => {
      const name = $('ap-hs-rename').value.trim();
      if (name.length < 2) return showResult(false, 'Type the new name.');
      send('admin:holdstones:org:rename', { orgId: id, name });
    });
    const newOrg = detail.querySelector('[data-hs-neworg]');
    if (newOrg) newOrg.addEventListener('click', () => {
      const name = $('ap-hs-neworg').value.trim();
      if (name.length < 2) return showResult(false, 'Give the organization a name.');
      st.hsNewName = name;
      send('admin:holdstones:org:create', {
        name,
        kind: $('ap-hs-neworg-kind').value,
        holdId: $('ap-hs-neworg-hold').value || null,
        parentId: $('ap-hs-neworg-parent').value || null
      });
    });
    for (const b of q$('[data-hs-goto]')) b.addEventListener('click', () => send('admin:holdstones:goto', { formId: Number(b.dataset.hsGoto) }));
    for (const b of q$('[data-hs-tool]')) b.addEventListener('click', () => send('admin:holdstones:parcel:tool', { parcelId: Number(b.dataset.hsTool) }));
    for (const b of q$('[data-hs-sign]')) b.addEventListener('click', () => {
      const input = detail.querySelector(`[data-hs-sign-input="${b.dataset.hsSign}"]`);
      const [parcelId, inside] = b.dataset.hsSign.split(':').map(Number);
      send('admin:holdstones:parcel:sign', { parcelId, inside: Boolean(inside), sign: input ? input.value.trim() : '' });
    });
    for (const b of q$('[data-hs-parcel]')) b.addEventListener('click', () => {
      const p = Number(b.dataset.hsParcel);
      st.hsParcelOpen = st.hsParcelOpen === p ? null : p;
      render();
    });
    for (const b of q$('[data-hs-addroom]')) b.addEventListener('click', () => {
      const name = detail.querySelector(`[data-hs-newroom="${b.dataset.hsAddroom}"]`).value.trim();
      if (name.length < 2) return showResult(false, 'Give the room a name.');
      send('admin:holdstones:room:create', { parcelId: Number(b.dataset.hsAddroom), name });
    });
    for (const b of q$('[data-hs-room-rename]')) b.addEventListener('click', () => {
      send('admin:holdstones:room:rename', { roomId: Number(b.dataset.hsRoomRename), name: detail.querySelector(`[data-hs-room-input="${b.dataset.hsRoomRename}"]`).value.trim() });
    });
    for (const b of q$('[data-hs-room-tool]')) b.addEventListener('click', () => send('admin:holdstones:room:tool', { roomId: Number(b.dataset.hsRoomTool) }));
    for (const b of q$('[data-hs-room-delete]')) b.addEventListener('click', () => send('admin:holdstones:room:delete', { roomId: Number(b.dataset.hsRoomDelete) }));
    for (const b of q$('[data-hs-building]')) b.addEventListener('click', () => send('admin:holdstones:buildings:make', { orgId: id, name: b.dataset.hsBuilding }));
    const makeAll = detail.querySelector('[data-hs-buildings]');
    if (makeAll) makeAll.addEventListener('click', () => send('admin:holdstones:buildings:make', { orgId: id }));
    for (const sel of q$('[data-hs-owner]')) sel.addEventListener('change', () => send('admin:holdstones:parcel:owner', { parcelId: Number(sel.dataset.hsOwner), characterId: Number(sel.value) }));
    const toolStop = detail.querySelector('[data-hs-toolstop]');
    if (toolStop) toolStop.addEventListener('click', () => send('admin:holdstones:parcel:stop', {}));
    const addParcel = detail.querySelector('[data-hs-addparcel]');
    if (addParcel) addParcel.addEventListener('click', () => {
      const name = $('ap-hs-newparcel').value.trim();
      if (name.length < 2) return showResult(false, 'Give the parcel a name.');
      send('admin:holdstones:parcel:create', { orgId: id, name });
    });
    for (const b of q$('[data-hs-remove]')) b.addEventListener('click', () => send('admin:holdstones:remove', { formId: Number(b.dataset.hsRemove) }));
    for (const b of q$('[data-hs-act]')) {
      b.addEventListener('click', () => toggleExpanded(b.dataset.hsAct, `${id}:${b.dataset.rank || b.dataset.cid}`));
    }
    for (const b of q$('[data-hs-leader]')) {
      b.addEventListener('click', () => send('admin:holdstones:rank:leader', { orgId: id, rankKey: b.dataset.hsLeader, leader: b.dataset.on === '1' }));
    }
    for (const b of q$('[data-hs-perks]')) {
      b.addEventListener('click', () => { st.hsPerkFor = st.hsPerkFor === b.dataset.hsPerks ? null : b.dataset.hsPerks; st.hsPerkQuery = ''; render(); });
    }
    for (const b of q$('[data-hs-crafts]')) {
      b.addEventListener('click', () => { st.hsCraftFor = st.hsCraftFor === b.dataset.hsCrafts ? null : b.dataset.hsCrafts; st.hsCraftQuery = ''; render(); });
    }
    const craftClose = detail.querySelector('[data-hs-craft-close]');
    if (craftClose) craftClose.addEventListener('click', () => { st.hsCraftFor = null; render(); });
    const setCrafts = (rankKey, change) => send('admin:holdstones:rank:crafts', { orgId: id, rankKey, ...change });
    for (const b of q$('[data-hs-craft-add]')) b.addEventListener('click', () => setCrafts(b.dataset.rank, { add: [b.dataset.hsCraftAdd] }));
    for (const b of q$('[data-hs-craft-del]')) b.addEventListener('click', () => setCrafts(b.dataset.rank, { remove: [b.dataset.hsCraftDel] }));
    const craftAll = detail.querySelector('[data-hs-craft-all]');
    if (craftAll) craftAll.addEventListener('click', () => setCrafts(craftAll.dataset.hsCraftAll, { add: [...q$('[data-hs-craft-add]')].map((b) => b.dataset.hsCraftAdd) }));
    const cq = detail.querySelector('[data-hs-craft-query]');
    if (cq) {
      cq.addEventListener('input', debounce(() => {
        st.hsCraftQuery = cq.value;
        if (cq.value.trim()) send('admin:holdstones:crafts:find', { query: cq.value.trim() });
        render();
        const again = $('ap-hs-detail').querySelector('[data-hs-craft-query]');
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      }, 250));
    }
    const perksOf = (key) => (org.ranks.find((r) => r.key === key) || { perks: [] }).perks;
    for (const b of q$('[data-hs-perk-add]')) {
      b.addEventListener('click', () => send('admin:holdstones:rank:perks', { orgId: id, rankKey: b.dataset.hsPerkAdd, perks: [...perksOf(b.dataset.hsPerkAdd), b.dataset.perk] }));
    }
    for (const b of q$('[data-hs-perk-del]')) {
      b.addEventListener('click', () => send('admin:holdstones:rank:perks', { orgId: id, rankKey: b.dataset.hsPerkDel, perks: perksOf(b.dataset.hsPerkDel).filter((pk) => pk !== b.dataset.perk) }));
    }
    const pq = detail.querySelector('[data-hs-perk-query]');
    if (pq) {
      pq.addEventListener('input', debounce(() => { st.hsPerkQuery = pq.value; render(); const again = $('ap-hs-detail').querySelector('[data-hs-perk-query]'); if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); } }, 200));
    }
    const closePicker = detail.querySelector('[data-hs-perk-close]');
    if (closePicker) closePicker.addEventListener('click', () => { st.hsPerkFor = null; render(); });
    for (const b of q$('[data-hs-member-cid]')) {
      b.addEventListener('click', () => { st.expanded = null; send('admin:holdstones:member:set', { orgId: id, characterId: Number(b.dataset.hsMemberCid), rankKey: b.dataset.rank }); });
    }
    for (const b of q$('[data-hs-kick]')) {
      b.addEventListener('click', () => send('admin:holdstones:member:set', { orgId: id, characterId: Number(b.dataset.hsKick), rankKey: 'none' }));
    }
    for (const b of q$('[data-hs-add-member]')) {
      b.addEventListener('click', () => {
        const n = $('ap-hs-newmember').value.trim().replace(/^#/, '');
        if (!/^\d{1,8}$/.test(n)) return showResult(false, 'Type the character number first (e.g. 12).');
        send('admin:holdstones:member:set', { orgId: id, number: n, rankKey: b.dataset.rank });
      });
    }
    const addRank = detail.querySelector('[data-hs-addrank]');
    if (addRank) {
      addRank.addEventListener('click', () => {
        const name = $('ap-hs-newrank').value.trim();
        const position = Number($('ap-hs-newpos').value);
        if (name.length < 2) return showResult(false, 'Give the rank a name.');
        if (!Number.isInteger(position) || position < 1 || position > 1000) return showResult(false, 'Position must be a whole number from 1 to 1000 (higher is more senior).');
        send('admin:holdstones:rank:add', { orgId: id, name, position, leader: $('ap-hs-newleader').checked });
      });
    }
    wireInline(detail, (value) => {
      const { kind, id: key } = st.expanded;
      const rankKey = key.slice(id.length + 1);
      if (kind === 'rename') {
        if (value.trim().length < 2) return showResult(false, 'A rank name needs at least 2 characters.');
        send('admin:holdstones:rank:rename', { orgId: id, rankKey, name: value.trim() });
      } else if (kind === 'delrank') {
        if (value.trim() !== 'REMOVE') return showResult(false, 'Type REMOVE to confirm.');
        send('admin:holdstones:rank:remove', { orgId: id, rankKey });
      } else if (kind === 'delorg') {
        if (value.trim() !== 'DELETE') return showResult(false, 'Type DELETE to confirm.');
        send('admin:holdstones:org:delete', { orgId: id });
      } else if (kind === 'allbuildings') {
        if (value.trim() !== 'MAKE') return showResult(false, 'Type MAKE to confirm.');
        send('admin:holdstones:buildings:make', { everywhere: true });
      }
      st.expanded = null;
      render();
    });
  }

  // ── server → page ────────────────────────────────────────────────────────
  window.handleAdminPanelData = function (payload) {
    const msg = typeof normalizePayload === 'function' ? normalizePayload(payload) : payload;
    if (!msg || !msg.channels) return;
    if (msg.sentAt !== undefined && msg.sentAt === st.lastSentAt) return;
    st.lastSentAt = msg.sentAt;
    const ch = msg.channels;

    if (ch.meta && ch.meta.denied) {
      // Not staff: the server already showed "Staff only."; just make sure nothing is open.
      if (st.open) { st.open = false; $('admin-panel').classList.remove('open'); }
      return;
    }
    for (const key of Object.keys(st.data)) {
      if (Object.prototype.hasOwnProperty.call(ch, key)) st.data[key] = ch[key];
    }
    if (ch.meta && ch.meta.openSeq != null && ch.meta.openSeq !== st.lastOpenSeq) {
      st.lastOpenSeq = ch.meta.openSeq;
      if (!st.open) openShell();
    }
    if (ch.result && ch.result.seq !== st.lastResultSeq) {
      const first = st.lastResultSeq === null && !st.open;
      st.lastResultSeq = ch.result.seq;
      if (st.giveInFlight) setGiveLock(false);
      if (st.spawnInFlight) setSpawnLock(false);
      if (!first) showResult(ch.result.ok, ch.result.message);
    }
    if (st.open) render();
  };

  window.AdminPanelKit = { esc, send, renderPager, scrollBodyTop, debounce, itemTypes: ITEM_TYPES };
  window.openAdminPanel = openAdminPanel;
  window.closeAdminPanel = closeAdminPanel;
  window.isAdminPanelOpen = () => st.open;

  // ── wiring (script loaded at the end of <body>) ──────────────────────────
  for (const btn of document.querySelectorAll('#admin-panel .pp-tab')) {
    btn.addEventListener('click', () => switchTab(btn.dataset.adminTab));
  }
  $('ap-close').addEventListener('click', closeAdminPanel);

  renderTypeChips();

  $('ap-char-query').addEventListener('input', debounce(searchCharacters, SEARCH_DEBOUNCE_MS));
  $('ap-char-retired').addEventListener('change', searchCharacters);
  // A new query always starts again at page 1.
  $('ap-item-query').addEventListener('input', debounce(() => searchItems(0), SEARCH_DEBOUNCE_MS));
  $('ap-creature-query').addEventListener('input', debounce(() => searchCreatures(0), SEARCH_DEBOUNCE_MS));
  $('ap-players-refresh').addEventListener('click', () => send('admin:players:refresh'));
  $('ap-mod-refresh').addEventListener('click', () => send('admin:players:refresh'));
  $('ap-borders').addEventListener('click', () => {
    const open = $('ap-borders').dataset.open !== '1';
    send('admin:borders:set', { open });
  });
  $('ap-hs-refresh').addEventListener('click', () => send('admin:holdstones:refresh'));
  $('ap-wl-refresh').addEventListener('click', () => send('admin:wildlife:refresh'));
  $('ap-rp-refresh').addEventListener('click', () => send('admin:repairs:refresh'));
  $('ap-hs-query').addEventListener('input', debounce(() => { st.hsQuery = $('ap-hs-query').value; render(); }, SEARCH_DEBOUNCE_MS));

  // One give at a time: a held Enter/Space on the focused button clicks it on
  // every key repeat, which once gave 1460 items in 41 s. The lock clears on
  // the server's answer, or after 3 s if none comes.
  function setGiveLock(on) {
    clearTimeout(st.giveInFlight);
    st.giveInFlight = on ? setTimeout(() => setGiveLock(false), 3000) : null;
    const btn = $('ap-item-give');
    if (btn) btn.disabled = Boolean(on);
  }
  $('ap-item-give').addEventListener('keydown', (e) => {
    if (e.repeat) e.preventDefault();
  });
  $('ap-item-give').addEventListener('click', () => {
    if (!st.selectedItem || st.giveInFlight) return;
    const count = Number($('ap-item-count').value);
    if (!Number.isInteger(count) || count < 1) return showResult(false, 'Count must be a whole number, 1 or more.');
    const target = $('ap-item-target').value.trim();
    setGiveLock(true);
    send('admin:items:give', {
      baseId: st.selectedItem.baseId,
      count,
      target: !target || /^(me|self)$/i.test(target) ? 'self' : target
    });
  });

  function setSpawnLock(on) {
    clearTimeout(st.spawnInFlight);
    st.spawnInFlight = on ? setTimeout(() => setSpawnLock(false), 3000) : null;
    const btn = $('ap-creature-spawn');
    if (btn && on) btn.disabled = true;
    if (btn && !on && st.open) render();
  }
  $('ap-creature-spawn').addEventListener('keydown', (e) => {
    if (e.repeat) e.preventDefault();
  });
  $('ap-creature-spawn').addEventListener('click', () => {
    if (!st.selectedCreature || st.spawnInFlight) return;
    setSpawnLock(true);
    const count = Math.min(10, Math.max(1, Math.floor(Number($('ap-creature-count') && $('ap-creature-count').value) || 1)));
    send('admin:creatures:spawn', { baseId: st.selectedCreature.baseId, count });
  });

  window.addEventListener('keydown', (event) => {
    if (!st.open || event.defaultPrevented) return;
    const t = event.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if (event.key === 'Escape') { closeAdminPanel(); return; }
    if (typing) return;
    // With the page focused the game ignores keys, so the bound key closes from here.
    const binds = typeof window.getKeybinds === 'function' ? window.getKeybinds() : null;
    const code = binds && binds['admin.open'] !== undefined ? binds['admin.open'] : DEFAULT_KEY;
    if (window.OathboundKeybinds && code !== null && window.OathboundKeybinds.scanCodeFromDomCode(event.code) === code) {
      event.preventDefault();
      closeAdminPanel();
    }
  });

  const hint = $('ap-foot-hint');
  document.addEventListener('oathbound:keybinds', (e) => {
    const code = e.detail ? e.detail['admin.open'] : DEFAULT_KEY;
    if (hint && window.OathboundKeybinds) {
      hint.textContent = code !== null && code !== undefined ? `${window.OathboundKeybinds.keyLabel(code)} or Esc to close · every action is logged` : 'Esc to close · every action is logged';
    }
  });
})();