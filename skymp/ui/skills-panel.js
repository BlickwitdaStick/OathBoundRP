/**
 * skills-panel.js — F3 skills menu (gamemode/skills-service.js)
 *
 * First visit: choose 1 to 3 skills to master. Afterwards: a rail of tabs
 * (one per skill category, plus Attributes). A category tab lists its skills;
 * the chosen one shows its level, what earns it EXP, its attribute's effect,
 * mastery actions (free slot anywhere, changes at a temple) and the five
 * tiers: each tier's line and its one pick.
 *
 * Server → CEF: `skillsPanelData` property → window.handleSkillsPanelData.
 * CEF → server: `skills:*` UI events. The server re-checks everything; this
 * file decides nothing. `sendUiEvent` is a global from index.html.
 *
 * Only plain DOM calls (createElement, appendChild, textContent, className):
 * the in-game browser is old CEF and the tests run against a minimal fake DOM.
 *
 * PANEL_VERSION: the server sends this file to launchers whose menu is older
 * (skills-service.js CEF_INJECTOR); raise it when the server data changes shape.
 */

(function () {
  'use strict';

  const PANEL_VERSION = 2;

  const CATEGORY_META = {
    profession: { name: 'Profession', rune: 'ᚲ' },
    combat: { name: 'Combat', rune: 'ᛏ' },
    armor: { name: 'Armor', rune: 'ᛉ' },
    movement: { name: 'Movement', rune: 'ᚱ' },
    magic: { name: 'Magic', rune: 'ᛗ' }
  };
  const CATEGORY_ORDER = ['profession', 'combat', 'armor', 'movement', 'magic'];
  const ATTRIBUTES_TAB = 'attributes';

  const state = {
    open: false,
    data: null,
    tab: null,
    selected: {},
    pick: [],
    spend: {}
  };

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function button(text, className, onClick, disabled) {
    const b = el('button', 'sk-btn' + (className ? ' ' + className : ''), text);
    b.type = 'button';
    b.disabled = Boolean(disabled);
    b.onclick = onClick;
    return b;
  }

  function signed(n) { return n > 0 ? '+' + n : String(n); }

  function progressBar(pct, className) {
    const bar = el('div', 'sk-bar' + (className ? ' ' + className : ''));
    const fill = el('div', 'sk-bar-fill');
    fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
    bar.appendChild(fill);
    return bar;
  }

  function skillPct(s) {
    if (s.legendary || !s.needed) return 100;
    return Math.round(100 * s.into / s.needed);
  }

  function tierBadge(s) {
    return el('span', 'sk-tier tier-' + String(s.tier || '').toLowerCase(), s.legendary ? 'Legendary' : s.tier);
  }

  function skillsOf(p) { return (p && p.skills) || []; }
  function skillByCode(p, code) { return skillsOf(p).find(s => s.code === code) || null; }

  /** "Strength 55: +1 One-Handed" */
  function attributeText(s) {
    if (!s.attributeName || s.attributeValue === null || s.attributeValue === undefined) return null;
    return s.attributeName + ' ' + s.attributeValue + ': ' + (s.modifier ? signed(s.modifier) : '±0') + ' ' + s.name;
  }

  function daysUntil(ts) {
    const ms = Math.max(0, Number(ts) - Date.now());
    const hours = Math.ceil(ms / 3600000);
    return hours > 48 ? Math.ceil(hours / 24) + ' days' : hours + ' hour' + (hours === 1 ? '' : 's');
  }

  // ── Start: choose up to three masteries ────────────────────────────────

  function renderChoice(root, data) {
    const p = data.profile || {};
    const max = (p.masteries && p.masteries.max) || 3;
    root.appendChild(el('p', 'sk-intro', 'Every skill grows with practice and stops at Adept. Choose up to ' + max +
      ' you will master: those can reach Master. You can fill an empty choice later, and change one at a temple.'));
    for (const group of data.catalog || []) {
      const section = el('div', 'sk-step');
      const head = el('div', 'sk-step-head');
      head.appendChild(el('span', 'sk-step-num', CATEGORY_META[group.category] ? CATEGORY_META[group.category].rune : '·'));
      head.appendChild(el('span', 'sk-step-title', group.name));
      section.appendChild(head);
      const locked = group.category === 'magic' && !p.magicUnlocked;
      if (locked) {
        section.appendChild(el('div', 'sk-note', 'Magic must be taught before it can be practised or mastered.'));
        root.appendChild(section);
        continue;
      }
      const grid = el('div', 'sk-cards');
      for (const s of group.skills) {
        const chosen = state.pick.includes(s.code);
        const card = el('button', 'sk-card' + (chosen ? ' selected' : ''));
        card.type = 'button';
        card.appendChild(el('div', 'sk-card-name', s.name));
        if (s.description) card.appendChild(el('div', 'sk-card-desc', s.description));
        if (s.earns) card.appendChild(el('div', 'sk-card-attr', 'EXP: ' + s.earns));
        if (s.attribute) card.appendChild(el('div', 'sk-card-attr', 'Governed by ' + s.attribute));
        card.onclick = () => {
          if (chosen) state.pick = state.pick.filter(c => c !== s.code);
          else if (state.pick.length < max) state.pick = state.pick.concat([s.code]);
          render();
        };
        grid.appendChild(card);
      }
      section.appendChild(grid);
      root.appendChild(section);
    }
    const bar = el('div', 'sk-actions sk-sticky');
    bar.appendChild(el('span', 'sk-note', state.pick.length ? state.pick.length + ' of ' + max + ' chosen.' : 'Choose 1 to ' + max + ' skills to master.'));
    bar.appendChild(button('Begin', 'primary', () => sendUiEvent('skills:choose', { skills: state.pick.slice() }), !state.pick.length));
    root.appendChild(bar);
  }

  // ── Chosen: rail + tab content ─────────────────────────────────────────

  function renderRail(root, p, tabs) {
    const rail = el('nav', 'sk-rail');
    for (const tab of tabs) {
      const isAttr = tab === ATTRIBUTES_TAB;
      const meta = isAttr ? { name: 'Attributes', rune: 'ᚨ' } : CATEGORY_META[tab];
      const b = el('button', 'sk-tab' + (state.tab === tab ? ' active' : ''));
      b.type = 'button';
      b.appendChild(el('span', 'sk-rune', meta.rune));
      b.appendChild(el('span', 'sk-tab-label', meta.name));
      if (isAttr && p.attributePoints > 0) b.appendChild(el('span', 'sk-badge', p.attributePoints));
      if (!isAttr) {
        const list = skillsOf(p).filter(s => s.category === tab);
        const pending = list.reduce((n, s) => n + (s.pendingPicks || 0), 0);
        if (pending) b.appendChild(el('span', 'sk-badge', pending));
        else if (tab === 'magic' && !p.magicUnlocked) b.appendChild(el('span', 'sk-tab-lock', '✕'));
        else {
          const top = list.slice().sort((a, c) => c.level - a.level)[0];
          if (top) b.appendChild(el('span', 'sk-tab-level', top.level));
        }
      }
      b.onclick = () => { state.tab = tab; render(); };
      rail.appendChild(b);
    }
    root.appendChild(rail);
  }

  function renderSkillTabs(root, list) {
    const row = el('div', 'sk-subtabs');
    for (const s of list) {
      const b = el('button', 'sk-subtab' + (state.selected[s.category] === s.code ? ' active' : ''));
      b.type = 'button';
      b.appendChild(el('span', '', (s.mastered ? '★ ' : '') + s.name));
      b.appendChild(el('span', 'sk-subtab-level', s.pendingPicks ? '◇ ' + s.level : s.level));
      b.onclick = () => { state.selected[s.category] = s.code; render(); };
      row.appendChild(b);
    }
    root.appendChild(row);
  }

  function masteryActions(root, p, s) {
    const m = p.masteries || { skills: [], max: 3, free: 0 };
    const box = el('div', 'sk-mastery');
    if (s.locked) {
      box.appendChild(el('div', 'sk-note', 'You have not learned the basics of spellcasting. Find a teacher who will show you.'));
      root.appendChild(box);
      return;
    }
    box.appendChild(el('div', 'sk-note', 'Masteries: ' + m.skills.length + ' of ' + m.max + '. ' +
      (s.mastered ? 'You are mastering ' + s.name + ': it can reach Master.' : s.name + ' stops at Adept (59) unless you master it.')));
    const actions = el('div', 'sk-actions');
    if (!s.mastered && m.free > 0) {
      actions.appendChild(button('Master ' + s.name, 'primary', () => sendUiEvent('skills:master', { skill: s.code })));
    }
    if (m.atTemple) {
      if (!m.canSwapNow) {
        box.appendChild(el('div', 'sk-node-why', 'You changed your masteries recently. Next change in ' + daysUntil(m.nextSwapAt) + '.'));
      } else if (s.mastered) {
        actions.appendChild(button('Set aside ' + s.name, '', () => sendUiEvent('skills:swap', { release: [s.code] })));
      } else if (m.free === 0) {
        for (const code of m.skills) {
          const other = skillByCode(p, code);
          actions.appendChild(button('Master instead of ' + (other ? other.name : code), '', () => sendUiEvent('skills:swap', { release: [code], master: s.code })));
        }
      }
    } else if (s.mastered || m.free === 0) {
      box.appendChild(el('div', 'sk-node-why', 'Masteries are changed at a temple. Each change makes the next wait longer (' + (m.cooldownDays || [1, 3, 7, 30]).join(', ') + ' days within a month).'));
    }
    if (actions.children && actions.children.length) box.appendChild(actions);
    root.appendChild(box);
  }

  function renderHero(root, p, s) {
    const hero = el('div', 'sk-hero');
    const left = el('div', 'sk-hero-main');
    left.appendChild(el('div', 'sk-hero-eyebrow', (s.practitioner || CATEGORY_META[s.category].name) + (s.mastered ? ' · mastered' : '')));
    left.appendChild(el('div', 'sk-hero-name', s.name));
    const meta = el('div', 'sk-hero-meta');
    meta.appendChild(tierBadge(s));
    meta.appendChild(el('span', 'sk-hero-level', 'Level ' + s.level + ' of ' + s.cap));
    const attr = attributeText(s);
    if (attr) meta.appendChild(el('span', 'sk-chip' + (s.modifier > 0 ? ' gold' : ''), attr));
    left.appendChild(meta);
    left.appendChild(progressBar(skillPct(s), 'big'));
    left.appendChild(el('div', 'sk-hero-exp', s.legendary ? 'Legendary' : (s.needed ? s.into + ' / ' + s.needed + ' EXP to level ' + (s.level + 1) : 'Highest level this skill can reach')));
    if (s.earns) left.appendChild(el('div', 'sk-hero-earns', 'Earns EXP: ' + s.earns));
    hero.appendChild(left);
    const right = el('div', 'sk-hero-points');
    right.appendChild(el('div', 'sk-points-num', s.pendingPicks || (s.mastered ? '★' : '·')));
    right.appendChild(el('div', 'sk-points-label', s.pendingPicks ? 'perk' + (s.pendingPicks === 1 ? '' : 's') + ' to choose' : (s.mastered ? 'mastered' : 'not mastered')));
    hero.appendChild(right);
    root.appendChild(hero);
    if (s.legendary && s.legendaryBonus) root.appendChild(el('div', 'sk-legend', 'Legendary bonus: ' + s.legendaryBonus));
  }

  function renderTiers(root, s) {
    root.appendChild(el('div', 'sk-section-title', 'Tiers'));
    const list = el('div', 'sk-tiers');
    for (const t of s.tiers || []) {
      const row = el('div', 'sk-tier-row' + (t.reached ? ' reached' : '') + (t.open ? '' : ' closed'));
      const head = el('div', 'sk-tier-head');
      head.appendChild(el('span', 'sk-tier tier-' + t.name.toLowerCase(), t.name));
      head.appendChild(el('span', 'sk-node-req', 'Lv ' + t.minLevel));
      if (!t.open) head.appendChild(el('span', 'sk-node-why', 'Mastery only'));
      row.appendChild(head);
      row.appendChild(el('div', 'sk-tier-line', t.line));
      const picks = el('div', 'sk-tier-picks');
      for (const o of t.picks || []) {
        const chosen = t.chosen === o.code;
        const canChoose = t.reached && !t.chosen;
        const node = el('div', 'sk-node ' + (chosen ? 'owned' : canChoose ? 'available' : 'locked'));
        node.appendChild(el('span', 'sk-node-mark', chosen ? '◆' : canChoose ? '◇' : '·'));
        const body = el('div', 'sk-node-body');
        body.appendChild(el('div', 'sk-node-name', o.name));
        if (o.effect) body.appendChild(el('div', 'sk-node-effect', o.effect));
        if (canChoose) body.appendChild(button('Choose', 'small primary', () => sendUiEvent('skills:pick', { skill: s.code, node: o.code })));
        node.appendChild(body);
        picks.appendChild(node);
      }
      if (t.picks && t.picks.length) {
        row.appendChild(el('div', 'sk-tier-pick-label', t.chosen ? 'Your pick' : (t.reached ? 'Choose one' : 'Choose one on reaching ' + t.name)));
        row.appendChild(picks);
      }
      list.appendChild(row);
    }
    root.appendChild(list);
  }

  function renderCategory(root, p, category) {
    const list = skillsOf(p).filter(s => s.category === category);
    if (!list.length) return;
    if (!list.some(s => s.code === state.selected[category])) {
      const first = list.find(s => s.mastered) || list.slice().sort((a, b) => b.level - a.level)[0];
      state.selected[category] = first.code;
    }
    renderSkillTabs(root, list);
    const skill = list.find(s => s.code === state.selected[category]);
    renderHero(root, p, skill);
    masteryActions(root, p, skill);
    if (!skill.locked) renderTiers(root, skill);
  }

  function renderAttributes(root, p) {
    const pending = Object.values(state.spend).reduce((a, b) => a + b, 0);
    const left = p.attributePoints - pending;
    const head = el('div', 'sk-attr-head');
    head.appendChild(el('div', 'sk-note', '50 is average. Every 5 above or below gives ±1 to the skills it governs.'));
    if (p.attributePoints > 0) head.appendChild(el('span', 'sk-chip gold', left + ' point' + (left === 1 ? '' : 's') + ' left'));
    root.appendChild(head);
    const grid = el('div', 'sk-attr-grid');
    for (const a of p.attributes) {
      const add = state.spend[a.key] || 0;
      const value = a.value + add;
      const row = el('div', 'sk-attr' + (add ? ' changed' : ''));
      const top = el('div', 'sk-attr-top');
      top.appendChild(el('span', 'sk-attr-name', a.name));
      top.appendChild(el('span', 'sk-attr-value', value + (add ? ' (' + signed(add) + ')' : '')));
      if (a.modifier) top.appendChild(el('span', 'sk-attr-mod ' + (a.modifier > 0 ? 'up' : 'down'), signed(a.modifier)));
      row.appendChild(top);
      const bar = progressBar(value, 'attr');
      bar.appendChild(el('span', 'sk-bar-mid'));
      row.appendChild(bar);
      if (a.governs && a.governs.length) {
        row.appendChild(el('div', 'sk-attr-governs', (a.modifier ? signed(a.modifier) : '±0') + ' to ' + a.governs.join(', ')));
      } else if (a.key === 'luck') {
        row.appendChild(el('div', 'sk-attr-governs', 'Better odds on drops and yields above 50.'));
      }
      if (p.attributePoints > 0) {
        const ctl = el('div', 'sk-attr-ctl');
        ctl.appendChild(button('−', 'small', () => { state.spend[a.key] = Math.max(0, add - 1); render(); }, add === 0));
        ctl.appendChild(button('+', 'small', () => { state.spend[a.key] = add + 1; render(); }, left <= 0 || value >= 100));
        row.appendChild(ctl);
      }
      grid.appendChild(row);
    }
    root.appendChild(grid);
    if (p.attributePoints > 0) {
      const bar = el('div', 'sk-actions');
      bar.appendChild(button('Reset', '', () => { state.spend = {}; render(); }, pending === 0));
      bar.appendChild(button('Confirm', 'primary', () => {
        const spend = state.spend;
        state.spend = {};
        sendUiEvent('skills:spendAttributes', { spend });
      }, pending === 0));
      root.appendChild(bar);
    }
  }

  function renderChosen(root, data) {
    const p = data.profile;
    const tabs = CATEGORY_ORDER.filter(c => skillsOf(p).some(s => s.category === c)).concat([ATTRIBUTES_TAB]);
    if (!tabs.includes(state.tab)) state.tab = tabs[0];
    const body = el('div', 'sk-body');
    renderRail(body, p, tabs);
    const main = el('div', 'sk-main');
    if (state.tab === ATTRIBUTES_TAB) renderAttributes(main, p);
    else renderCategory(main, p, state.tab);
    body.appendChild(main);
    root.appendChild(body);
  }

  function renderHeaderChips(head, data) {
    const p = data && data.profile;
    if (!p || !p.chosen) return;
    const chips = el('div', 'sk-head-chips');
    chips.appendChild(el('span', 'sk-chip', 'Level ' + p.characterLevel));
    if (p.masteries) chips.appendChild(el('span', 'sk-chip', 'Masteries ' + p.masteries.skills.length + '/' + p.masteries.max));
    if (p.masteries && p.masteries.atTemple) chips.appendChild(el('span', 'sk-chip gold', 'At a temple'));
    if (p.soul) chips.appendChild(el('span', 'sk-chip', 'Soul: ' + p.soul.tier + ' ' + p.soul.level + (p.soul.expBonusPct ? ' (+' + p.soul.expBonusPct + '% EXP)' : '')));
    if (p.race) chips.appendChild(el('span', 'sk-chip', p.race));
    head.appendChild(chips);
  }

  // ── Shell ──────────────────────────────────────────────────────────────

  function render() {
    const panel = $('skills-panel');
    if (!panel) return;
    panel.innerHTML = '';
    const shell = el('div', 'sk-shell');
    const head = el('div', 'sk-head');
    const text = el('div', 'sk-head-text');
    text.appendChild(el('div', 'sk-eyebrow', 'ᛋ  Skills'));
    text.appendChild(el('div', 'sk-title', state.data && state.data.profile && state.data.profile.chosen ? 'Your path' : 'Choose your path'));
    head.appendChild(text);
    renderHeaderChips(head, state.data);
    const close = button('×', 'sk-close', closePanel);
    close.setAttribute('aria-label', 'Close');
    head.appendChild(close);
    shell.appendChild(head);

    const result = state.data && state.data.result;
    if (result && result.message) shell.appendChild(el('div', 'sk-result ' + (result.ok ? 'ok' : 'bad'), result.message));

    const content = el('div', 'sk-content');
    if (!state.data) content.appendChild(el('div', 'sk-note', 'Loading…'));
    else if (!state.data.profile.chosen) renderChoice(content, state.data);
    else renderChosen(content, state.data);
    shell.appendChild(content);
    panel.appendChild(shell);
  }

  // The key press that opened the menu (F3, or the Esc taps that close
  // Skyrim's Tab menu) can reach the page right after focus moves; it must
  // not close the menu again. Same idea as CHAT_OPEN_GUARD_MS in index.html.
  const OPEN_KEY_GUARD_MS = 400;

  function openPanel() {
    state.open = true;
    state.openedAt = Date.now();
    const panel = $('skills-panel');
    if (panel) {
      panel.classList.add('open');
      panel.setAttribute('aria-hidden', 'false');
    }
    render();
    sendUiEvent('skills:open', {});
  }

  function closePanel() {
    state.open = false;
    state.spend = {};
    const panel = $('skills-panel');
    if (panel) {
      panel.classList.remove('open');
      panel.setAttribute('aria-hidden', 'true');
    }
    sendUiEvent('skills:close', {});
  }

  // Server data only fills a menu the player opened (F3 / Tab → Skills), which
  // also focused the browser. It used to open the menu itself, so the value
  // re-delivered at login, or the answer to `skills:open` arriving after the
  // player had already closed it, put the menu on screen with no cursor.
  window.handleSkillsPanelData = (data) => {
    state.data = typeof normalizePayload === 'function' ? normalizePayload(data) : data;
    if (state.open) render();
  };

  window.openSkillsPanel = openPanel;

  /** Scan code of the "Open skills menu" keybind (F3 until the server says otherwise). */
  function skillsKeyCode() {
    const binds = typeof window.getKeybinds === 'function' ? window.getKeybinds() : null;
    return binds && Object.prototype.hasOwnProperty.call(binds, 'skills.open') ? binds['skills.open'] : 61;
  }

  window.addEventListener('keydown', (event) => {
    if (!state.open || event.defaultPrevented) return;
    if (event.repeat || Date.now() - (state.openedAt || 0) < OPEN_KEY_GUARD_MS) return;
    if (event.key === 'Escape') { closePanel(); return; }
    // While the menu has focus the game ignores keys, so its own key closes it
    // from here (same as F2 for the player panel). Not while typing.
    const t = event.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const code = skillsKeyCode();
    const KB = window.OathboundKeybinds;
    if (KB && code !== null && code !== undefined && KB.scanCodeFromDomCode(event.code) === code) {
      event.preventDefault();
      closePanel();
    }
  });

  window.SkillsPanel = { open: openPanel, close: closePanel, isOpen: () => state.open, version: PANEL_VERSION };
})();
