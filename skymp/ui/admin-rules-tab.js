/**
 * admin-rules-tab.js — F8 panel, Skills & tiers
 *
 * Every item with the skill and tier it takes to use it and to make it, and
 * its recipes. A click on an item opens them for editing; Save applies to
 * everyone online at once (gamemode/item-rules-service.js). Buttons only: the
 * in-game browser draws no dropdown popups.
 */

(function () {
  'use strict';

  const kit = window.AdminPanelKit;
  if (!kit) return;
  const { esc, send, renderPager, scrollBodyTop, debounce } = kit;
  const NONE = 'none';
  const SHOW = [['all', 'All'], ['use', 'Needs a skill to use'], ['make', 'Can be made'], ['changed', 'Changed']];
  // What the benches make: no books, scrolls, keys and the like.
  const TYPES = kit.itemTypes.filter(([t]) => !['BOOK', 'SCRL', 'KEYM', 'SLGM', 'LIGH'].includes(t));

  const st = { query: '', type: '', show: 'all', skill: '', tier: null, open: null, draft: {}, filters: false, recipe: null, picking: null };
  const $ = (id) => document.getElementById(id);

  function search(offset, extra) {
    send('admin:rules:search', { query: st.query, type: st.type, show: st.show, skill: st.skill, tier: st.tier, offset: Number(offset) || 0, ...extra });
  }

  function shut() {
    st.open = null;
    st.draft = {};
    st.recipe = null;
    st.picking = null;
  }

  function refilter() {
    shut();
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
      <div class="ap-toolbar"><input id="ap-ru-query" class="ap-input grow" type="search" maxlength="64" placeholder="Search items, e.g. steel sword, or a FormID 0x00012eb7"><button type="button" id="ap-ru-more" class="ap-btn" data-filters aria-expanded="false">Filters</button></div>
      <div id="ap-ru-show" class="ap-chips" role="group" aria-label="Show"></div>
      <div id="ap-ru-filters" hidden>
      <div id="ap-ru-types" class="ap-chips" role="group" aria-label="Item type"></div>
      <div id="ap-ru-skills" class="ap-chips" role="group" aria-label="Skill"></div>
      <div id="ap-ru-tiers" class="ap-chips" role="group" aria-label="Tier"></div>
      </div>
      <div id="ap-ru-notice"></div>
      <div id="ap-ru-pager" class="ap-pager"></div>
      <div id="ap-ru-list" class="ap-list"></div>`;
    $('ap-ru-query').addEventListener('input', debounce(() => { st.query = $('ap-ru-query').value; shut(); search(0); }, 250));
    root.addEventListener('input', onInput);
    root.addEventListener('click', onClick);
  }

  function skillNames(data) {
    const names = new Map(data.makeSkills);
    for (const list of Object.values(data.useSkills)) for (const [code, name] of list) names.set(code, name);
    return names;
  }

  function renderFilters(data) {
    const on = [st.type, st.skill, st.tier !== null].filter(Boolean).length;
    $('ap-ru-more').textContent = on ? `Filters (${on})` : 'Filters';
    $('ap-ru-more').setAttribute('aria-expanded', String(st.filters));
    $('ap-ru-filters').hidden = !st.filters;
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
    const title = side === 'use' ? 'To use it' : 'To make it, every recipe';
    if (side === 'use' && !row.canUse) return `<div class="ap-ru-edit"><h4>${title}</h4><p>Not worn or wielded, so using it never asks for a skill.</p></div>`;
    if (side === 'make' && !normal) return `<div class="ap-ru-edit"><h4>${title}</h4><p>${row.recipes.length ? 'Set it on each recipe below.' : 'No recipe makes this.'}</p></div>`;
    const now = own || (side === 'make' && row.made) || normal;
    const draft = st.draft[side] || { skill: now.skill, tier: now.tier };
    const skills = [[NONE, 'Anyone'], ...(side === 'use' ? data.useSkills[row.type] : data.makeSkills)];
    if (!skills.some(([c]) => c === draft.skill)) skills.push([draft.skill, names.get(draft.skill) || draft.skill]);
    const tiers = draft.skill === NONE ? '' : `<div class="ap-chips">${chips(data.tiers.map((t, i) => [String(i), t]), String(draft.tier), `pick-tier-${side}`)}</div>`;
    const info = [];
    if (own) info.push(`Default: ${text(normal, data, names)}${normal.mixed ? ' and up' : ''}`);
    if (side === 'make' && normal.recipes > 1) info.push(`${normal.recipes} recipes make it${normal.mixed ? ' and ask for different things' : ''}; a change here covers all of them`);
    const changed = !sameSide(draft, now) || Boolean(now.off && st.draft[side]) || (!own && now.mixed);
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

  // ── recipes ──────────────────────────────────────────────────────────────

  const STATES = { changed: 'Changed', new: 'New', off: 'Taken out', moved: 'Now makes something else' };
  const times = (n, name) => `${n > 1 ? `${n} × ` : ''}${name}`;
  const refOf = (r) => (r.id ? { id: r.id } : { replaces: r.replaces });
  const keyOf = (r) => (r.id ? `i${r.id}` : `p${r.replaces}`);

  function recipeCard(r, data, names) {
    const who = r.never ? 'Nobody' : text(r, data, names);
    const off = r.state === 'off';
    const undo = r.state === 'new' ? '' : r.state === 'plugin' ? '' : `<button type="button" class="ap-btn" data-recipe-reset="${keyOf(r)}">Back to default</button>`;
    const out = off ? '' : `<button type="button" class="ap-btn" data-recipe-off="${keyOf(r)}">${r.state === 'new' ? 'Delete' : 'Take out'}</button>`;
    return `
      <div class="ap-ru-recipe${off ? ' off' : ''}">
        <div class="ap-ru-what">
          <strong>${esc(r.inputs.map(([, n, name]) => times(n, name)).join(' + ') || 'Nothing')} → ${esc(times(r.count, r.itemName))}</strong>
          <span>${esc(r.benchName)} · ${esc(who)}${STATES[r.state] ? ` · <em>${STATES[r.state]}</em>` : ''}</span>
          ${r.limited && r.state === 'plugin' ? '<span>The plugin also asks for a rank, a quest or a perk here. A changed recipe does not.</span>' : ''}
        </div>
        <div class="ap-ru-actions"><button type="button" class="ap-btn" data-recipe-edit="${keyOf(r)}">${off ? 'Change' : 'Edit'}</button>${out}${undo}</div>
      </div>`;
  }

  const stepper = (what, n, name) => `<span class="ap-ru-count"><button type="button" class="ap-btn" data-step="${what}" data-by="-1" aria-label="One less ${esc(name)}">−</button><input class="ap-input" type="text" inputmode="numeric" maxlength="3" value="${esc(String(n))}" data-count="${what}" aria-label="How many ${esc(name)}"><button type="button" class="ap-btn" data-step="${what}" data-by="1" aria-label="One more ${esc(name)}">+</button></span>`;

  function recipeForm(data) {
    const d = st.recipe;
    const benches = data.benches.some(([id]) => id === d.bench) || !d.bench ? data.benches : [...data.benches, [d.bench, d.benchName]];
    const skills = [[NONE, 'Anyone'], ...data.makeSkills];
    const full = d.inputs.length >= data.maxInputs;
    return `
      <div class="ap-ru-form">
        <h4>${d.id || d.replaces ? 'Change the recipe' : 'New recipe'}</h4>
        <div class="ap-ru-line"><span class="ap-ru-label">Makes</span>${stepper('result', d.count, d.itemName)}<strong>${esc(d.itemName)}</strong><button type="button" class="ap-btn" data-pick-for="result">Other item</button></div>
        ${d.inputs.map(([, n, name], i) => `<div class="ap-ru-line"><span class="ap-ru-label">${i ? '' : 'From'}</span>${stepper(String(i), n, name)}<strong>${esc(name)}</strong><button type="button" class="ap-btn" data-drop="${i}" aria-label="Remove ${esc(name)}">Remove</button></div>`).join('')}
        <div class="ap-ru-line"><span class="ap-ru-label">${d.inputs.length ? '' : 'From'}</span>
          <input id="ap-ru-pick" class="ap-input grow" type="search" maxlength="64" autocomplete="off" value="${esc(d.search)}" ${full && d.pickFor === 'input' ? 'disabled' : ''}
            placeholder="${d.pickFor === 'result' ? 'Search what it makes' : full ? `At most ${data.maxInputs} ingredients` : 'Search an ingredient to add'}">
          ${d.pickFor === 'result' ? '<button type="button" class="ap-btn" data-pick-for="input">Cancel</button>' : ''}</div>
        <div id="ap-ru-picks" class="ap-ru-picks">${picks()}</div>
        <span class="ap-ru-label">Bench</span><div class="ap-chips">${chips(benches.map(([id, n]) => [String(id), n]), String(d.bench), 'recipe-bench')}</div>
        <span class="ap-ru-label">Skill</span><div class="ap-chips">${chips(skills, d.skill, 'recipe-skill')}</div>
        ${d.skill === NONE ? '' : `<span class="ap-ru-label">Tier</span><div class="ap-chips">${chips(data.tiers.map((t, i) => [String(i), t]), String(d.tier), 'recipe-tier')}</div>`}
        <div class="ap-ru-actions">
          <button type="button" id="ap-ru-save" class="ap-btn primary" data-recipe-save ${complete(d) ? '' : 'disabled'}>${d.saving ? 'Saving…' : 'Save recipe'}</button>
          <button type="button" class="ap-btn" data-recipe-cancel>Cancel</button>
        </div>
      </div>`;
  }

  const good = (n) => Number.isInteger(n) && n >= 1 && n <= 999;
  const complete = (d) => !d.saving && good(d.count) && Boolean(d.bench) && d.inputs.length > 0 && d.inputs.every(([, n]) => good(n));

  function picks() {
    const d = st.recipe;
    if (!d.search.trim() || !d.found) return '';
    if (!d.found.length) return '<p>Nothing found.</p>';
    return d.found.map((e, i) => `<button type="button" class="ap-ru-pick" data-take="${i}"><strong>${esc(e.name)}</strong><span>${esc(e.editorId || '')} · ${esc(e.plugin)}</span></button>`).join('');
  }

  function recipeSection(row, data, names) {
    if (!data.recipesReady) return '';
    const list = row.recipes;
    const cards = list.map((r) => (st.recipe && st.recipe.key === keyOf(r) ? recipeForm(data) : recipeCard(r, data, names))).join('');
    return `
      <div class="ap-ru-recipes">
        <h4>Recipes</h4>
        ${cards || (st.recipe ? '' : '<p>Nothing makes this yet.</p>')}
        ${st.recipe && st.recipe.key === 'new' ? recipeForm(data) : '<div class="ap-ru-actions"><button type="button" class="ap-btn" data-recipe-new>Add a recipe</button></div>'}
      </div>`;
  }

  function startRecipe(row, r) {
    const usual = row.recipes.find((x) => x.state !== 'off') || row.recipes[0];
    st.picking = null;
    st.recipe = {
      key: r ? keyOf(r) : 'new', id: (r && r.id) || null, replaces: (r && r.replaces) || null,
      item: r ? r.item : row.baseId, itemName: r ? r.itemName : row.name, count: r ? r.count : 1,
      bench: r ? r.bench : (usual && usual.bench) || null, benchName: r ? r.benchName : (usual && usual.benchName) || '',
      inputs: r ? r.inputs.map((i) => [...i]) : [],
      skill: r ? r.skill : (usual && usual.skill) || NONE, tier: r ? r.tier : (usual && usual.tier) || 0,
      pickFor: 'input', search: '', found: null, saving: false
    };
  }

  /** The form closes once the list has what was saved; after a refusal it stays as it was. */
  function settleRecipe(data) {
    const d = st.recipe;
    if (!d || !d.saving) return;
    d.saving = false;
    const same = (r) => r.state !== 'plugin' && r.state !== 'off' && r.item === d.item && r.count === d.count && r.bench === d.bench && r.skill === d.skill
      && (d.skill === NONE || r.tier === d.tier) && r.inputs.length === d.inputs.length && r.inputs.every(([id, n]) => d.inputs.some((i) => i[0] === id && i[1] === n));
    const row = data && data.results.find((r) => r.baseId === st.open);
    if (!row || row.recipes.some(same) || (!d.replaces && d.item !== st.open)) st.recipe = null;
  }

  function count(what, n) {
    const d = st.recipe;
    if (what === 'result') d.count = n; else if (d.inputs[Number(what)]) d.inputs[Number(what)][1] = n;
  }

  const askPicks = debounce(() => {
    if (!st.recipe || !st.recipe.search.trim()) return;
    st.picking = st.recipe.search;
    search(st.data.offset, { pick: st.picking });
  }, 250);

  function onInput(event) {
    const el = event.target;
    if (!st.recipe) return;
    if (el.id === 'ap-ru-pick') {
      st.recipe.search = el.value;
      if (!el.value.trim()) { st.recipe.found = null; $('ap-ru-picks').innerHTML = ''; }
      askPicks();
    } else if (el.dataset.count !== undefined) {
      count(el.dataset.count, /^\d+$/.test(el.value.trim()) ? Number(el.value.trim()) : 0);
      $('ap-ru-save').disabled = !complete(st.recipe);
    }
  }

  function redraw(focusPick) {
    render(st.data);
    if (focusPick && $('ap-ru-pick')) $('ap-ru-pick').focus();
  }

  /** True when the click was for the recipes. */
  function recipeClick(d, row) {
    const byKey = (key) => row.recipes.find((r) => keyOf(r) === key);
    if (d.recipeNew !== undefined) { startRecipe(row, null); redraw(true); return true; }
    if (d.recipeEdit) { startRecipe(row, byKey(d.recipeEdit)); redraw(); return true; }
    if (d.recipeOff) { st.recipe = null; send('admin:rules:set', { baseId: st.open, action: 'recipe:off', recipe: refOf(byKey(d.recipeOff)) }); return true; }
    if (d.recipeReset) { st.recipe = null; send('admin:rules:set', { baseId: st.open, action: 'recipe:reset', recipe: refOf(byKey(d.recipeReset)) }); return true; }
    const r = st.recipe;
    if (!r) return false;
    if (d.recipeCancel !== undefined) { st.recipe = null; redraw(); return true; }
    if (d.step !== undefined) {
      const now = d.step === 'result' ? r.count : r.inputs[Number(d.step)][1];
      count(d.step, Math.min(999, Math.max(1, now + Number(d.by))));
      redraw();
      return true;
    }
    if (d.drop !== undefined) { r.inputs.splice(Number(d.drop), 1); redraw(); return true; }
    if (d.pickFor) { Object.assign(r, { pickFor: d.pickFor, search: '', found: null }); redraw(true); return true; }
    if (d.take !== undefined) {
      const e = r.found[Number(d.take)];
      const had = r.inputs.find(([id]) => id === e.baseId);
      if (r.pickFor === 'result') Object.assign(r, { item: e.baseId, itemName: e.name });
      else if (had) had[1] = Math.min(999, had[1] + 1);
      else r.inputs.push([e.baseId, 1, e.name]);
      Object.assign(r, { pickFor: 'input', search: '', found: null });
      redraw(true);
      return true;
    }
    if (d.recipeBench) { r.bench = Number(d.recipeBench); redraw(); return true; }
    if (d.recipeSkill) { r.skill = d.recipeSkill; redraw(); return true; }
    if (d.recipeTier) { r.tier = Number(d.recipeTier); redraw(); return true; }
    if (d.recipeSave !== undefined) {
      r.saving = true;
      send('admin:rules:set', { baseId: st.open, action: 'recipe:save', recipe: { id: r.id, replaces: r.replaces, item: r.item, count: r.count, bench: r.bench, inputs: r.inputs.map(([id, n]) => [id, n]), skill: r.skill, tier: r.tier } });
      redraw();
      return true;
    }
    return false;
  }

  function render(data) {
    build();
    if (data && data !== st.data) {
      if (st.recipe && data.pick && data.pick.query === st.picking) {
        st.data = data;
        st.picking = null;
        st.recipe.found = data.pick.results;
        $('ap-ru-picks').innerHTML = picks();
        return;
      }
      settleRecipe(data);
    }
    st.data = data;
    renderFilters(data);
    const list = $('ap-ru-list');
    if (!data) { list.innerHTML = '<div class="pp-empty">Waiting for the server…</div>'; return; }
    const notices = [data.note, data.stored === false && 'Not stored yet: run migration v70 on the database. Changes are lost on restart until then.',
      data.recipesStored === false && 'Recipes are not stored yet: run migration v80 on the database. They are lost on restart until then.',
      data.makeReady === false && 'Oathbound_Misc.esp is not on this server, so only the skill to use an item can be changed.',
      data.makeReady !== false && data.recipesReady === false && 'This server has an older Oathbound_Misc.esp, so recipes cannot be made or changed yet.'].filter(Boolean);
    $('ap-ru-notice').innerHTML = notices.map((n) => `<div class="ap-notice">${esc(n)}</div>`).join('');
    renderPager($('ap-ru-pager'), data, (offset) => { shut(); scrollBodyTop(); search(offset); });
    const names = skillNames(data);
    list.innerHTML = data.results.length ? data.results.map((r) => `
      <div class="ap-ru-row${st.open === r.baseId ? ' open' : ''}">
        <button type="button" class="ap-ru-head" data-open="${r.baseId}" aria-expanded="${st.open === r.baseId}">
          <span class="ap-main"><span class="ap-name">${esc(r.name)}</span><span class="ap-sub">${esc(r.editorId || '')} · ${esc(r.plugin)}</span></span>
          ${cell('Use', r.use, r.defaultUse, data, names, r.canUse ? '' : '—')}
          ${cell('Make', r.make || (r.recipes.some((x) => x.state !== 'plugin') && r.made), r.made, data, names, r.made ? '' : '—')}
        </button>
        ${st.open === r.baseId ? `<div class="ap-ru-body">${editor('use', r, data, names)}${editor('make', r, data, names)}${recipeSection(r, data, names)}</div>` : ''}
      </div>`).join('') : '<div class="pp-empty">Nothing found.</div>';
  }

  function openRow() {
    return st.data && st.data.results.find((r) => r.baseId === st.open);
  }

  function draftOf(side) {
    const r = openRow();
    const now = r[side] || (side === 'use' ? r.defaultUse : r.made || r.defaultMake);
    return st.draft[side] || { skill: now.skill, tier: now.tier };
  }

  function onClick(event) {
    const b = event.target.closest('button');
    if (!b || !st.data) return;
    const d = b.dataset;
    if (d.filters !== undefined) { st.filters = !st.filters; renderFilters(st.data); return; }
    if (d.show !== undefined) { st.show = d.show; refilter(); return; }
    if (d.type !== undefined) { st.type = d.type; refilter(); return; }
    if (d.skill !== undefined) { st.skill = d.skill; refilter(); return; }
    if (d.tier !== undefined) { st.tier = d.tier === '' ? null : Number(d.tier); refilter(); return; }
    if (d.open !== undefined) {
      const next = st.open === Number(d.open) ? null : Number(d.open);
      shut();
      st.open = next;
      render(st.data);
      return;
    }
    if (!openRow()) return;
    if (recipeClick(d, openRow())) return;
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
