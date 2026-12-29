/**
 * skills-panel.js — F3 skills menu (gamemode/skills-service.js)
 *
 * First visit: choose 1 to 5 skills. Only chosen skills exist for the
 * character. Afterwards: a rail of tabs (one per category the character has a
 * skill in, Add a skill when a choice is open or at a temple, and Attributes).
 * A category tab lists its skills; the selected one shows its level, what
 * earns it EXP, its attribute's effect, set-aside at a temple and the five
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

  const PANEL_VERSION = 8;

  const CATEGORY_META = {
    profession: { name: 'Profession', rune: 'ᚲ' },
    combat: { name: 'Combat', rune: 'ᛏ' },
    armor: { name: 'Armor', rune: 'ᛉ' },
    movement: { name: 'Movement', rune: 'ᚱ' },
    magic: { name: 'Magic', rune: 'ᛗ' }
  };
  const CATEGORY_ORDER = ['profession', 'combat', 'armor', 'movement', 'magic'];
  const STATUS_TAB = 'status';
  const ATTRIBUTES_TAB = 'attributes';
  const ADD_TAB = 'add';
  const CLASSES_TAB = 'classes';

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

  /** Same numbers as luckBonusChance in the server's core/skills.js. */
  function luckText(luck) {
    const pct = Math.round(Math.max(0, Math.min(100, luck) - 50) * 2) / 10;
    return pct + '% chance of one more when you fish, mine, chop wood, milk or pick. Grows above 50.';
  }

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

  // ── Start: choose up to five skills ────────────────────────────────────

  const MAGIC_NOTE = 'Magic is apart from your skills: once a teacher shows you the basics, every school opens, each able to reach Master.';

  function renderChoice(root, data) {
    const p = data.profile || {};
    const max = (p.masteries && p.masteries.max) || 5;
    root.appendChild(el('p', 'sk-intro', 'Choose up to ' + max + ' skills. Only the skills you choose are yours: they grow with' +
      ' practice and can reach Master. You can fill an empty choice later, and change one at a temple.'));
    for (const group of data.catalog || []) {
      const section = el('div', 'sk-step');
      const head = el('div', 'sk-step-head');
      head.appendChild(el('span', 'sk-step-num', CATEGORY_META[group.category] ? CATEGORY_META[group.category].rune : '·'));
      head.appendChild(el('span', 'sk-step-title', group.name));
      section.appendChild(head);
      if (group.category === 'magic') {
        section.appendChild(el('div', 'sk-note', MAGIC_NOTE));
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
    bar.appendChild(el('span', 'sk-note', state.pick.length ? state.pick.length + ' of ' + max + ' chosen.' : 'Choose 1 to ' + max + ' skills.'));
    bar.appendChild(button('Begin', 'primary', () => sendUiEvent('skills:choose', { skills: state.pick.slice() }), !state.pick.length));
    root.appendChild(bar);
  }

  // ── Chosen: rail + tab content ─────────────────────────────────────────

  function renderRail(root, p, tabs) {
    const rail = el('nav', 'sk-rail');
    for (const tab of tabs) {
      const isAttr = tab === ATTRIBUTES_TAB;
      const isAdd = tab === ADD_TAB;
      const isStatus = tab === STATUS_TAB;
      const isClasses = tab === CLASSES_TAB;
      const meta = isClasses ? { name: 'Classes', rune: 'ᛟ' } : isStatus ? { name: 'Status', rune: 'ᛊ' } : isAttr ? { name: 'Attributes', rune: 'ᚨ' } : isAdd ? { name: 'Add a skill', rune: '+' } : CATEGORY_META[tab];
      const b = el('button', 'sk-tab' + (state.tab === tab ? ' active' : ''));
      b.type = 'button';
      b.appendChild(el('span', 'sk-rune', meta.rune));
      b.appendChild(el('span', 'sk-tab-label', meta.name));
      if (isAttr && p.attributePoints > 0) b.appendChild(el('span', 'sk-badge', p.attributePoints));
      if (isAdd && p.masteries && p.masteries.free > 0) b.appendChild(el('span', 'sk-badge', p.masteries.free));
      if (isClasses && !p.classes.current && p.classes.groups.some(g => g.classes.some(c => c.open))) b.appendChild(el('span', 'sk-badge', '!'));
      if (!isAttr && !isAdd && !isStatus && !isClasses) {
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
      b.appendChild(el('span', '', s.name));
      b.appendChild(el('span', 'sk-subtab-level', s.pendingPicks ? '◇ ' + s.level : s.level));
      b.onclick = () => { state.selected[s.category] = s.code; render(); };
      row.appendChild(b);
    }
    root.appendChild(row);
  }

  function masteryActions(root, p, s) {
    if (s.category === 'magic') {
      root.appendChild(el('div', 'sk-note', s.code === 'shamanism'
        ? 'Shamanism does not count toward your skills. Your rank among the Skaal sets how far it goes.'
        : 'Magic does not count toward your skills. Every school can reach Master.'));
      return;
    }
    const m = p.masteries || { skills: [], max: 5, free: 0 };
    const box = el('div', 'sk-mastery');
    box.appendChild(el('div', 'sk-note', 'Skills: ' + m.skills.length + ' of ' + m.max + '.'));
    const actions = el('div', 'sk-actions');
    if (m.atTemple) {
      if (!m.canSwapNow) {
        box.appendChild(el('div', 'sk-node-why', 'You changed your skills recently. Next change in ' + daysUntil(m.nextSwapAt) + '.'));
      } else if (s.mastered) {
        actions.appendChild(button('Set aside ' + s.name, '', () => sendUiEvent('skills:swap', { release: [s.code] })));
      }
    } else {
      box.appendChild(el('div', 'sk-node-why', 'Skills are set aside at a temple. Each change makes the next wait longer (' +
        (m.cooldownDays || [1, 3, 7, 30]).join(', ') + ' days within a month). A skill set aside keeps its EXP.'));
    }
    if (actions.children && actions.children.length) box.appendChild(actions);
    root.appendChild(box);
  }

  /** Skills the character does not have: take one up in a free choice, or swap one at a temple. */
  function renderAdd(root, p, data) {
    const m = p.masteries || { skills: [], max: 5, free: 0 };
    const available = p.available || [];
    if (m.free > 0) {
      root.appendChild(el('p', 'sk-intro', 'You have ' + m.free + ' open choice' + (m.free === 1 ? '' : 's') +
        '. A skill you take up stays yours until you set it aside at a temple.'));
    } else if (m.atTemple && m.canSwapNow) {
      root.appendChild(el('p', 'sk-intro', 'All your choices are taken. Here at the temple you may give one up for another.'));
    } else {
      root.appendChild(el('p', 'sk-intro', 'All your choices are taken. Visit a temple to change one.'));
    }
    for (const group of data.catalog || []) {
      const list = group.skills.filter(s => available.includes(s.code));
      if (!list.length) continue;
      const section = el('div', 'sk-step');
      const head = el('div', 'sk-step-head');
      head.appendChild(el('span', 'sk-step-num', CATEGORY_META[group.category] ? CATEGORY_META[group.category].rune : '·'));
      head.appendChild(el('span', 'sk-step-title', group.name));
      section.appendChild(head);
      const grid = el('div', 'sk-cards');
      for (const s of list) {
        const card = el('div', 'sk-card');
        card.appendChild(el('div', 'sk-card-name', s.name));
        if (s.description) card.appendChild(el('div', 'sk-card-desc', s.description));
        if (s.earns) card.appendChild(el('div', 'sk-card-attr', 'EXP: ' + s.earns));
        const actions = el('div', 'sk-actions');
        if (m.free > 0) {
          actions.appendChild(button('Take up ' + s.name, 'small primary', () => sendUiEvent('skills:master', { skill: s.code })));
        } else if (m.atTemple && m.canSwapNow) {
          for (const code of m.skills) {
            const other = skillByCode(p, code);
            actions.appendChild(button('Instead of ' + (other ? other.name : code), 'small',
              () => sendUiEvent('skills:swap', { release: [code], master: s.code })));
          }
        }
        if (actions.children && actions.children.length) card.appendChild(actions);
        grid.appendChild(card);
      }
      section.appendChild(grid);
      root.appendChild(section);
    }
    if (!p.magicUnlocked) root.appendChild(el('div', 'sk-note', MAGIC_NOTE));
  }

  /** One class at a time, from two skills at Adept, taken and changed at a temple. */
  function renderClasses(root, p) {
    const k = p.classes;
    if (k.current) {
      const hero = el('div', 'sk-hero');
      const main = el('div', 'sk-hero-main');
      main.appendChild(el('div', 'sk-hero-eyebrow', 'Your class'));
      main.appendChild(el('div', 'sk-hero-name', k.current.name));
      main.appendChild(el('div', 'sk-node-effect', k.current.perk));
      if (k.current.gear) main.appendChild(el('div', 'sk-hero-earns', k.current.gear));
      hero.appendChild(main);
      root.appendChild(hero);
    }
    root.appendChild(el('p', 'sk-intro', 'Two skills at Adept (level ' + k.level + ') open three classes. You have one class at a time, with one perk that is always on. ' +
      'It is taken and changed at a temple, and goes if you set aside a skill it needs. Only you see it.'));
    if (k.nextAt && !k.canChange) root.appendChild(el('div', 'sk-node-why', 'You changed your class recently. Next change in ' + daysUntil(k.nextAt) + '.'));
    else if (!k.atTemple) root.appendChild(el('div', 'sk-node-why', 'Go inside a temple to take or change a class.'));
    for (const g of k.groups) {
      const section = el('div', 'sk-step');
      const head = el('div', 'sk-step-head');
      head.appendChild(el('span', 'sk-step-title', g.needs.map(n => n.name).join(' and ')));
      for (const n of g.needs) head.appendChild(el('span', 'sk-chip' + (n.ok ? ' gold' : ''), n.name + ': ' + (n.level ? 'level ' + n.level : 'not yours')));
      section.appendChild(head);
      const grid = el('div', 'sk-cards');
      for (const c of g.classes) {
        const mine = k.current && k.current.code === c.code;
        const card = el('div', 'sk-card' + (mine ? ' selected' : ''));
        card.appendChild(el('div', 'sk-card-name', c.name));
        card.appendChild(el('div', 'sk-card-desc', c.perk));
        if (c.gear) card.appendChild(el('div', 'sk-card-attr', c.gear));
        if (c.needs) card.appendChild(el('div', 'sk-card-attr', 'Needs ' + c.needs + ' at Adept.'));
        if (mine) card.appendChild(el('div', 'sk-card-attr', 'Your class'));
        else if (c.open && k.canChange) {
          const actions = el('div', 'sk-actions');
          actions.appendChild(button('Become ' + (/^[AEIOU]/.test(c.name) ? 'an ' : 'a ') + c.name, 'small primary', () => sendUiEvent('skills:class', { code: c.code })));
          card.appendChild(actions);
        }
        grid.appendChild(card);
      }
      section.appendChild(grid);
      root.appendChild(section);
    }
  }

  function renderHero(root, p, s) {
    const hero = el('div', 'sk-hero');
    const left = el('div', 'sk-hero-main');
    left.appendChild(el('div', 'sk-hero-eyebrow', (s.practitioner || CATEGORY_META[s.category].name)));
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
    right.appendChild(el('div', 'sk-points-num', s.pendingPicks || '★'));
    right.appendChild(el('div', 'sk-points-label', s.pendingPicks ? 'perk' + (s.pendingPicks === 1 ? '' : 's') + ' to choose' : 'chosen'));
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
      row.appendChild(head);
      row.appendChild(el('div', 'sk-tier-line', t.line));
      const picks = el('div', 'sk-tier-picks');
      for (const o of t.picks || []) {
        const chosen = t.chosen === o.code;
        const canChoose = t.reached && !t.chosen;
        const node = el('div', 'sk-node ' + (chosen ? 'owned' : canChoose ? 'available' : 'locked'));
        node.appendChild(el('span', 'sk-node-mark', chosen ? '◆' : canChoose ? '◇' : '·'));
        const body = el('div', 'sk-node-body');
        if (o.path) body.appendChild(el('div', 'sk-node-path', o.path));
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

  const VITAL_COLORS = {
    health: 'linear-gradient(90deg, #7a1f1a, #c8473b)',
    magicka: 'linear-gradient(90deg, #1f3f7a, #4f86d0)',
    stamina: 'linear-gradient(90deg, #2c5a24, #6aa84f)'
  };

  function renderStatus(root, p) {
    const st = p.stats;
    if (!st) { root.appendChild(el('div', 'sk-note', 'No stats yet.')); return; }
    const v = p.vitals || {};
    root.appendChild(el('div', 'sk-note', 'Health, magicka and stamina start at 100; Endurance, Strength, Intelligence, Willpower and Agility raise them.'));
    const grid = el('div', 'sk-attr-grid');
    // The game's own numbers when the client has sent them (buffs, potions
    // and gear included); the server's otherwise.
    const live = state.live;
    const buff = (top, base, value) => {
      const d = Math.round(value - base);
      if (d) top.appendChild(el('span', 'sk-attr-mod ' + (d > 0 ? 'up' : 'down'), signed(d)));
    };
    const pool = (name, max, pct, cls, from, liveBar) => {
      const row = el('div', 'sk-attr');
      const top = el('div', 'sk-attr-top');
      top.appendChild(el('span', 'sk-attr-name', name));
      const base = max;
      if (liveBar) {
        max = Math.max(1, liveBar[1]);
        pct = liveBar[0] / max;
      }
      const now = typeof pct === 'number' ? Math.round(pct * max) : max;
      top.appendChild(el('span', 'sk-attr-value', now + ' / ' + max));
      buff(top, base, max);
      row.appendChild(top);
      const bar = el('div', 'sk-bar big');
      const fill = el('div', 'sk-bar-fill');
      fill.style.width = Math.max(0, Math.min(100, typeof pct === 'number' ? pct * 100 : 100)) + '%';
      fill.style.background = VITAL_COLORS[cls];
      bar.appendChild(fill);
      row.appendChild(bar);
      row.appendChild(el('div', 'sk-attr-governs', from));
      grid.appendChild(row);
    };
    pool('Health', st.Health, v.health, 'health', 'From Endurance and Strength', live && live.health);
    pool('Magicka', st.Magicka, v.magicka, 'magicka', 'From Intelligence and Willpower', live && live.magicka);
    pool('Stamina', st.Stamina, v.stamina, 'stamina', 'From Agility and Endurance', live && live.stamina);
    const flat = (name, base, value, unit, from) => {
      const row = el('div', 'sk-attr');
      const top = el('div', 'sk-attr-top');
      top.appendChild(el('span', 'sk-attr-name', name));
      top.appendChild(el('span', 'sk-attr-value', value + unit));
      buff(top, base, value);
      row.appendChild(top);
      row.appendChild(el('div', 'sk-attr-governs', from));
      grid.appendChild(row);
    };
    flat('Carry weight', st.CarryWeight, live ? live.carry : st.CarryWeight, '', 'From Strength');
    flat('Speed', st.SpeedMult, live ? live.speed : st.SpeedMult, '%', 'From Speed');
    root.appendChild(grid);

    root.appendChild(el('div', 'sk-fx-title', 'Active effects'));
    const effects = live && Array.isArray(live.effects) ? live.effects : [];
    if (!effects.length) {
      root.appendChild(el('div', 'sk-note', 'Nothing on you right now.'));
      return;
    }
    const list = el('div', 'sk-fx-list');
    for (const fx of groupEffects(effects)) {
      const row = el('div', 'sk-fx' + (fx.bad ? ' bad' : ''));
      row.appendChild(el('div', 'sk-fx-name', fx.name));
      for (const line of fx.lines) {
        const body = el('div', 'sk-fx-line');
        body.appendChild(el('span', 'sk-fx-text', line.text + (line.times > 1 ? ' (×' + line.times + ')' : '')));
        if (line.left >= 0) body.appendChild(el('span', 'sk-fx-left', formatLeft(line.left)));
        row.appendChild(body);
        if (line.from.length) row.appendChild(el('div', 'sk-fx-from', 'From ' + line.from.join(', ')));
      }
      list.appendChild(row);
    }
    root.appendChild(list);
  }

  function amount(n) { return String(n >= 10 ? Math.round(n) : Math.round(n * 10) / 10); }

  /** The game's description with its numbers filled in; the changed value when it has none. */
  function effectText(fx) {
    const text = String(fx.text || '').replace(/<([^>]*)>/g, (_, tag) => {
      const t = tag.trim().toLowerCase();
      if (t === 'mag') return amount(fx.magnitude);
      if (t === 'dur') return amount(fx.duration);
      return t.startsWith('global=') ? '' : tag;
    }).trim();
    if (text) return text;
    if (fx.value && fx.magnitude) return fx.value + ' ' + (fx.bad ? '−' : '+') + amount(fx.magnitude);
    return 'The game has no description for this.';
  }

  /**
   * One row for each name. What the same source does twice is shown once; the
   * same thing from two sources (two rings) counts both.
   */
  function groupEffects(effects) {
    const rows = new Map();
    for (const fx of effects) {
      const key = (fx.bad ? '1' : '0') + String(fx.name).toLowerCase();
      if (!rows.has(key)) rows.set(key, { name: String(fx.name), bad: Boolean(fx.bad), lines: new Map() });
      const lines = rows.get(key).lines;
      const text = effectText(fx);
      if (!lines.has(text)) lines.set(text, { text, left: -1, times: 0, from: [] });
      const line = lines.get(text);
      const from = String(fx.from || '');
      if (!line.times || !line.from.includes(from)) line.times += 1;
      if (!line.from.includes(from)) line.from.push(from);
      line.left = Math.max(line.left, Number(fx.left));
    }
    return [...rows.values()]
      .map(r => ({
        ...r,
        lines: [...r.lines.values()].map(l => ({ ...l, from: l.from.filter(f => f && f.toLowerCase() !== r.name.toLowerCase()) }))
      }))
      .sort((a, b) => (a.bad - b.bad) || a.name.localeCompare(b.name));
  }

  function formatLeft(s) {
    if (s >= 3600) return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
    if (s >= 60) return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
    return s + 's';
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
        row.appendChild(el('div', 'sk-attr-governs', luckText(value)));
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
    const m = p.masteries || {};
    const canAdd = (p.available || []).length > 0 && (m.free > 0 || (m.atTemple && m.canSwapNow));
    const tabs = [STATUS_TAB].concat(CATEGORY_ORDER.filter(c => skillsOf(p).some(s => s.category === c))
      .concat(p.classes ? [CLASSES_TAB] : []).concat(canAdd ? [ADD_TAB] : []).concat([ATTRIBUTES_TAB]));
    if (!tabs.includes(state.tab)) state.tab = tabs[0];
    const body = el('div', 'sk-body');
    renderRail(body, p, tabs);
    const main = el('div', 'sk-main');
    if (state.tab === STATUS_TAB) renderStatus(main, p);
    else if (state.tab === ATTRIBUTES_TAB) renderAttributes(main, p);
    else if (state.tab === CLASSES_TAB) renderClasses(main, p);
    else if (state.tab === ADD_TAB) renderAdd(main, p, data);
    else renderCategory(main, p, state.tab);
    body.appendChild(main);
    root.appendChild(body);
  }

  function renderHeaderChips(head, data) {
    const p = data && data.profile;
    if (!p || !p.chosen) return;
    const chips = el('div', 'sk-head-chips');
    chips.appendChild(el('span', 'sk-chip', 'Level ' + p.characterLevel));
    if (p.masteries) chips.appendChild(el('span', 'sk-chip', 'Skills ' + p.masteries.skills.length + '/' + p.masteries.max));
    if (p.masteries && p.masteries.atTemple) chips.appendChild(el('span', 'sk-chip gold', 'At a temple'));
    if (p.soul) chips.appendChild(el('span', 'sk-chip', 'Soul: ' + p.soul.tier + ' ' + p.soul.level + (p.soul.expBonusPct ? ' (+' + p.soul.expBonusPct + '% EXP)' : '')));
    if (p.race) chips.appendChild(el('span', 'sk-chip', p.race));
    head.appendChild(chips);
  }

  // ── Shell ──────────────────────────────────────────────────────────────

  function render() {
    const panel = $('skills-panel');
    if (!panel) return;
    // A click re-renders the whole panel; keep every list where it was
    // instead of jumping back to the top. Opening the panel starts fresh.
    const scrolls = [];
    if (!state.freshScroll && panel.querySelectorAll) {
      panel.querySelectorAll('*').forEach((node) => {
        if ((node.scrollTop || node.scrollLeft) && typeof node.className === 'string') scrolls.push([node.className, node.scrollTop, node.scrollLeft]);
      });
    }
    state.freshScroll = false;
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
    for (const [cls, top, left] of scrolls) {
      const node = cls && panel.getElementsByClassName ? panel.getElementsByClassName(cls)[0] : null;
      if (node) { node.scrollTop = top; node.scrollLeft = left; }
    }
  }

  // The key press that opened the menu (K, or the Esc taps that close
  // Skyrim's Tab menu) can reach the page right after focus moves; it must
  // not close the menu again. Same idea as CHAT_OPEN_GUARD_MS in index.html.
  const OPEN_KEY_GUARD_MS = 400;

  function openPanel() {
    state.open = true;
    state.openedAt = Date.now();
    state.freshScroll = true;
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

  // Server data only fills a menu the player opened (K / Tab → Skills), which
  // also focused the browser. It used to open the menu itself, so the value
  // re-delivered at login, or the answer to `skills:open` arriving after the
  // player had already closed it, put the menu on screen with no cursor.
  window.handleSkillsPanelData = (data) => {
    state.data = typeof normalizePayload === 'function' ? normalizePayload(data) : data;
    if (state.open) render();
  };

  // The game's live bars, carry weight, speed and active effects (sent by the
  // client once a second when they change); redraws the Status tab only.
  window.handleLiveStatus = (live) => {
    state.live = live && typeof live === 'object' ? live : null;
    if (state.open && state.tab === STATUS_TAB && state.data && state.data.profile && state.data.profile.chosen) render();
  };

  window.openSkillsPanel = openPanel;

  /** Scan code of the "Open skills menu" keybind (K until the server says otherwise). */
  function skillsKeyCode() {
    const binds = typeof window.getKeybinds === 'function' ? window.getKeybinds() : null;
    return binds && Object.prototype.hasOwnProperty.call(binds, 'skills.open') ? binds['skills.open'] : 37;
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
