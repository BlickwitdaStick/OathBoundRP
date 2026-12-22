/**
 * admin-rules-tab.js — F8 panel, Skills & tiers
 *
 * Every item with the skill and tier it takes to use it and to make it. A
 * click on an item opens both for editing; Save applies to everyone online at
 * once (gamemode/item-rules-service.js). Buttons only: the in-game browser
 * draws no dropdown popups.
 */

(function () {
  'use strict';

  const kit = window.AdminPanelKit;
  if (!kit) return;
  const { esc, send, renderPager, scrollBodyTop, debounce } = kit;
  const NONE = 'none';
  const SHOW = [['all', 'All'], ['use', 'Needs a skill to use'], ['make', 'Can be made'], ['changed', 'Changed']];
  const TYPES = kit.itemTypes;

  const st = { query: '', type: '', show: 'all', skill: '', tier: null, open: null, draft: {}, sawSkills: null };
  const $ = (id) => document.getElementById(id);

  function search(offset) {
    send('admin:rules:search', { query: st.query, type: st.type, show: st.show, skill: st.skill, tier: st.tier, offset: Number(offset) || 0 });
  }

  function refilter() {
    st.open = null;
    st.draft = {};
    renderFilters(st.data);
    search(0);
  }

  function chips(list, active, attr) {
    return list.map(([v, l]) => `<button type="button" class="ap-type${v === active ? ' active' : ''}" data-${attr}="${esc(v)}">${esc(l)}</button>`).join('');
  }

  function build() {
    const root = $('ap-section-rules');
    if (!root || $('ap-ru-list')) return;
    root.innerHTML = `
      <div class="ap-toolbar"><input id="ap-ru-query" class="ap-input grow" type="search" maxlength="64" placeholder="Search items, e.g. steel sword, or a FormID 0x00012eb7"></div>
      <div id="ap-ru-show" class="ap-chips" role="group" aria-label="Show"></div>
      <div id="ap-ru-types" class="ap-chips" role="group" aria-label="Item type"></div>
      <div id="ap-ru-skills" class="ap-chips" role="group" aria-label="Skill"></div>
      <div id="ap-ru-tiers" class="ap-chips" role="group" aria-label="Tier"></div>
      <div id="ap-ru-notice"></div>
      <div id="ap-ru-pager" class="ap-pager"></div>
      <div id="ap-ru-list" class="ap-list"></div>`;
    $('ap-ru-query').addEventListener('input', debounce(() => { st.query = $('ap-ru-query').value; st.open = null; search(0); }, 250));
    root.addEventListener('click', onClick);
  }

  function skillNames(data) {
    const names = new Map(data.makeSkills);
    for (const list of Object.values(data.useSkills)) for (const [code, name] of list) names.set(code, name);
    return names;
  }

  function renderFilters(data) {
    $('ap-ru-show').innerHTML = chips(SHOW.map(([v, l]) => [v, v === 'changed' && data ? `${l} (${data.changed})` : l]), st.show, 'show');
    $('ap-ru-types').innerHTML = chips(TYPES, st.type, 'type');
    if (!data || !data.makeSkills) return;
    $('ap-ru-skills').innerHTML = chips([['', 'Any skill'], ...[...skillNames(data)].sort((a, b) => a[1].localeCompare(b[1]))], st.skill, 'skill');
    $('ap-ru-tiers').innerHTML = chips([['', 'Any tier'], ...data.tiers.map((t, i) => [String(i), t])], st.tier === null ? '' : String(st.tier), 'tier');
  }

  function text(side, data, names) {
    if (side && side.off) return 'Cannot be made';
    if (!side || side.skill === NONE) return 'Anyone';
    return `${data.tiers[side.tier]} ${names.get(side.skill) || side.skill}`;
  }

  /** The two cells of a row. */
  function cell(label, own, normal, data, names, off) {
    const value = off || text(own || normal, data, names) + (!own && normal && normal.mixed ? ' and up' : '');
    return `<div class="ap-ru-cell${own ? ' changed' : ''}${off ? ' off' : ''}"><span>${label}</span><strong>${esc(value)}</strong></div>`;
  }

  function sameSide(a, b) {
    return Boolean(a && b) && a.skill === b.skill && (a.skill === NONE || a.tier === b.tier);
  }

  function editor(side, row, data, names) {
    const own = row[side];
    const normal = side === 'use' ? row.defaultUse : row.defaultMake;
    const title = side === 'use' ? 'To use it' : 'To make it';
    if (side === 'use' && !row.canUse) return `<div class="ap-ru-edit"><h4>${title}</h4><p>Not worn or wielded, so using it never asks for a skill.</p></div>`;
    if (side === 'make' && !normal) return `<div class="ap-ru-edit"><h4>${title}</h4><p>No recipe makes this.</p></div>`;
    const now = own || normal;
    const draft = st.draft[side] || { skill: now.skill, tier: now.tier };
    const skills = [[NONE, 'Anyone'], ...(side === 'use' ? data.useSkills[row.type] : data.makeSkills)];
    if (!skills.some(([c]) => c === draft.skill)) skills.push([draft.skill, names.get(draft.skill) || draft.skill]);
    const tiers = draft.skill === NONE ? '' : `<div class="ap-chips">${chips(data.tiers.map((t, i) => [String(i), t]), String(draft.tier), `pick-tier-${side}`)}</div>`;
    const info = [];
    if (own) info.push(`Default: ${text(normal, data, names)}${normal.mixed ? ' and up' : ''}`);
    if (side === 'make' && normal.recipes > 1) info.push(`${normal.recipes} recipes make it${normal.mixed ? ' and ask for different things' : ''}; a change covers all of them`);
    const changed = !sameSide(draft, now) || Boolean(now.off && st.draft[side]) || (!own && normal.mixed);
    return `
      <div class="ap-ru-edit">
        <h4>${title}</h4>
        <div class="ap-chips">${chips(skills, draft.skill, `pick-skill-${side}`)}</div>
        ${tiers}
        ${info.length ? `<p>${esc(info.join('. '))}.</p>` : ''}
        <div class="ap-ru-actions">
          <button type="button" class="ap-btn primary" data-save="${side}" ${changed ? '' : 'disabled'}>Save</button>
          ${own ? `<button type="button" class="ap-btn" data-default="${side}">Back to default</button>` : ''}
        </div>
      </div>`;
  }

  function render(data) {
    build();
    st.data = data;
    renderFilters(data);
    const list = $('ap-ru-list');
    if (!data) { list.innerHTML = '<div class="pp-empty">Waiting for the server…</div>'; return; }
    const notices = [data.note, data.stored === false && 'Not stored yet: run migration v70 on the database. Changes are lost on restart until then.',
      data.makeReady === false && 'Oathbound_Recipes.esp is not on this server, so only the skill to use an item can be changed.'].filter(Boolean);
    $('ap-ru-notice').innerHTML = notices.map((n) => `<div class="ap-notice">${esc(n)}</div>`).join('');
    renderPager($('ap-ru-pager'), data, (offset) => { st.open = null; st.draft = {}; scrollBodyTop(); search(offset); });
    const names = skillNames(data);
    list.innerHTML = data.results.length ? data.results.map((r) => `
      <div class="ap-ru-row${st.open === r.baseId ? ' open' : ''}">
        <button type="button" class="ap-ru-head" data-open="${r.baseId}" aria-expanded="${st.open === r.baseId}">
          <span class="ap-main"><span class="ap-name">${esc(r.name)}</span><span class="ap-sub">${esc(r.editorId || '')} · ${esc(r.plugin)}</span></span>
          ${cell('Use', r.use, r.defaultUse, data, names, r.canUse ? '' : '—')}
          ${cell('Make', r.make, r.defaultMake, data, names, r.defaultMake ? '' : '—')}
        </button>
        ${st.open === r.baseId ? `<div class="ap-ru-body">${editor('use', r, data, names)}${editor('make', r, data, names)}</div>` : ''}
      </div>`).join('') : '<div class="pp-empty">Nothing found.</div>';
  }

  function openRow() {
    return st.data && st.data.results.find((r) => r.baseId === st.open);
  }

  function draftOf(side) {
    const r = openRow();
    const now = r[side] || (side === 'use' ? r.defaultUse : r.defaultMake);
    return st.draft[side] || { skill: now.skill, tier: now.tier };
  }

  function onClick(event) {
    const b = event.target.closest('button');
    if (!b || !st.data) return;
    const d = b.dataset;
    if (d.show !== undefined) { st.show = d.show; refilter(); return; }
    if (d.type !== undefined) { st.type = d.type; refilter(); return; }
    if (d.skill !== undefined) { st.skill = d.skill; refilter(); return; }
    if (d.tier !== undefined) { st.tier = d.tier === '' ? null : Number(d.tier); refilter(); return; }
    if (d.open !== undefined) {
      st.open = st.open === Number(d.open) ? null : Number(d.open);
      st.draft = {};
      render(st.data);
      return;
    }
    if (!openRow()) return;
    for (const side of ['use', 'make']) {
      const cap = side === 'use' ? 'Use' : 'Make';
      if (d[`pickSkill${cap}`] !== undefined) { st.draft[side] = { ...draftOf(side), skill: d[`pickSkill${cap}`] }; render(st.data); return; }
      if (d[`pickTier${cap}`] !== undefined) { st.draft[side] = { ...draftOf(side), tier: Number(d[`pickTier${cap}`]) }; render(st.data); return; }
    }
    const side = d.save || d.default;
    if (!side) return;
    const change = d.save ? draftOf(side) : { skill: null };
    delete st.draft[side];
    b.disabled = true;
    send('admin:rules:set', { baseId: st.open, side, ...change });
  }

  build();
  window.AdminRulesTab = { render, search };
})();
