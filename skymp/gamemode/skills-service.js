/**
 * skills-service.js — Skills, attributes, soul level and persisted progression
 *
 * Rules: core/skills.js (levels, tiers, EXP, attributes, slots) and
 * core/skill-trees.js (tree nodes). This file stores them (migration v36),
 * exposes commands and the F3 menu, awards EXP, and keeps the player's own
 * game in step with the server.
 *
 * ─── Server owns progression, the client is told what to be ────────────────
 * SkyMP saves inventory, server-side spells, equipment and a few stats, but
 * not perks, not skill levels and nothing a mod script adds on the client.
 * So the server is the only record. At every login (and after every change)
 * the `oathboundProgression` property carries, for the owner only:
 *   - `av`     Skyrim actor values: skill levels (with attribute modifiers)
 *              and the stats attributes drive (health, carry weight, …);
 *   - `perks`  tree perks the character owns + mirrored mod perks;
 *   - `spells` mirrored mod spells (Mundus stones, Pilgrim blessings, …);
 *   - `tracked` every perk/spell of the tracked mods, so the client can
 *              report which ones it has.
 * The client snippet adds what is missing. The event source reports tracked
 * mod forms back every few seconds (only when they change) and reports
 * combat hits, being struck and spell casts for EXP.
 *
 * ⚠️ Actor values set this way live on the player's client (SkyMP's
 * `SetActorValue` is client-side too). The server re-applies them at every
 * login, which is what makes them stick; server-side damage math does not
 * see them.
 *
 * ─── EXP by practice ─────────────────────────────────────────────────────────
 * Every skill is known at Novice; the first EXP creates its row. Magic needs
 * the basics of spellcasting first. Profession EXP arrives through
 * core/skill-activity.js (mining, crafting, jobs); combat, armor, movement and
 * magic EXP from the client reports below, throttled per skill so spamming
 * does not out-level real play. Three skills can be mastered (to 99), the rest
 * stop at Adept (core/skills.js); each tier gives a line and a pick
 * (core/skill-trees.js).
 */

'use strict';

const skills = require('./core/skills');
const trees = require('./core/skill-trees');
const gearTiers = require('./core/gear-tiers');
const progressionForms = require('./core/progression-forms');
const rankKits = require('./core/rank-kits');
const knownSpells = require('./core/known-spells');
const craftSkills = require('./core/craft-skills');
const skillActivity = require('./core/skill-activity');
const formNames = require('./core/form-names');
const weaponDamage = require('./core/weapon-damage');
const classes = require('./core/classes');
const classService = require('./class-service');
const itemRules = require('./item-rules-service');
const { actorRef, baseRef } = require('./core/papyrus');

const fs = require('fs');
const path = require('path');

const MODULE_ID = 'skills';
const FLAG = 'ENABLE_SKILLS_SERVICE';
const PROPERTY = 'oathboundProgression';
const PANEL_PROPERTY = 'skillsPanelData';
const REPORT_EVENT = '_onProgressionReport';
const PERMISSION = 'manage_skills';

/** EXP per reported action, and the minimum gap between two awards per skill. */
const EXP_RULES = Object.freeze({
  hit: 4,
  powerHitFactor: 3,
  dummyHit: 2,
  /** Levels a client may claim for a hit (the world tops out far below). */
  maxHitLevel: 100,
  struck: 3,
  cast: 5,
  block: 4,
  sneak: 3,
  sneakAttack: 8,
  lockpick: 15,
  pickpocket: 15,
  potion: 12,
  enchant: 15,
  run: 3,
  jump: 2,
  minGapMs: 2000
});

/** Soul EXP per soul event (soul-service.js). */
const SOUL_EXP = Object.freeze({
  'soul.sign.revealed': 10,
  'soul.resolved': 15,
  'soul.mark.created': 40,
  'soul.path.advanced': 100
});

/** Legacy profession-service codes → skill codes. */
const PROFESSION_TO_SKILL = Object.freeze({
  miner: 'prospector',
  lumberjack: 'carpenter',
  hunter: 'hunter',
  farmer: 'farmer',
  smelter: 'metal_worker',
  blacksmith: 'metal_worker',
  tanner: 'outfitter',
  enchanter: 'enchanter',
  cook: 'innkeeper',
  innkeeper: 'innkeeper'
});

/** Skyrim WEAP animation types (Weapon.GetWeaponType). */
function skillForWeaponType(type) {
  const t = Number(type);
  if (t === 0) return 'unarmed';
  if (t >= 1 && t <= 4) return 'one_handed';
  if (t === 5 || t === 6) return 'two_handed';
  if (t === 7 || t === 9) return 'archery';
  return null; // staff (8) or unknown
}

/** Armor.GetWeightClass on the body slot: 0 light, 1 heavy, 2 clothing/robes. */
function skillForWeightClass(weightClass) {
  const w = Number(weightClass);
  if (w === 0) return 'light_armor';
  if (w === 1) return 'heavy_armor';
  if (w === 2) return 'mage_armor';
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Client code
// ─────────────────────────────────────────────────────────────────────────────

/** Shared between the property snippet and the event source (same client). */
const CLIENT_STORE = "((ctx.sp && ctx.sp.storage) ? ctx.sp.storage : (typeof globalThis !== 'undefined' ? globalThis : {}))";

/**
 * Applies the server's progression when a new value arrives (new `sentAt`).
 * Idempotent: perks/spells the player already has are skipped.
 */
/**
 * Runs inside the CEF page. The in-game UI is installed by the player's
 * launcher (Data/Platform/UI), so a launcher built before the skills menu has
 * no `skills-panel.js`: the F3 key reached `handlePlayerShortcutKey`, which
 * ignored it. This adds the menu's CSS, its container and its script to the
 * page, and teaches the shortcut handler `skills:open` — only when the page
 * does not have the menu already (a newer launcher makes this a no-op).
 */
const CEF_INJECTOR = `(function (ui) {
  // A launcher built before the skills menu also has a keybinds.js without
  // "Open skills menu", so the Controls tab had no row to rebind it (the key
  // itself works: the server's bindings include it). Add the row.
  var kb = window.OathboundKeybinds;
  try {
    if (kb && kb.ACTIONS && !kb.ACTIONS.some(function (a) { return a && a.id === 'skills.open'; })) {
      kb.ACTIONS.push({ id: 'skills.open', label: 'Open skills menu', hint: 'Profession, skills, trees and attributes' });
      if (kb.DEFAULT_BINDINGS && !Object.prototype.hasOwnProperty.call(kb.DEFAULT_BINDINGS, 'skills.open')) kb.DEFAULT_BINDINGS['skills.open'] = 61;
    }
  } catch (e) {}
  // A launcher whose menu is older than the server's (PANEL_VERSION in
  // skills-panel.js; launchers up to 0.2.5 have none, read as 1) gets the
  // server's menu on top: its CSS after the old one, its script replacing
  // window.SkillsPanel / openSkillsPanel / handleSkillsPanelData. The page's
  // own F3 handler calls window.openSkillsPanel, so it opens the new menu.
  var pageVersion = window.SkillsPanel ? (window.SkillsPanel.version || 1) : 0;
  if (pageVersion && ui && ui.js && (ui.version || 1) > pageVersion) {
    try { if (window.SkillsPanel.isOpen && window.SkillsPanel.isOpen() && window.SkillsPanel.close) window.SkillsPanel.close(); } catch (e) {}
    var upStyle = document.createElement('style');
    upStyle.textContent = ui.css || '';
    document.head.appendChild(upStyle);
    var upScript = document.createElement('script');
    upScript.textContent = ui.js;
    document.body.appendChild(upScript);
  }
  // A launcher that already has the menu (0.2.0 to 0.2.4) ships a
  // skills-panel.js that opens the menu by itself when data arrives, without
  // focus: data now only reaches a menu the player has open.
  if (window.SkillsPanel && !window.__obSkillsDataGuard && typeof window.handleSkillsPanelData === 'function') {
    window.__obSkillsDataGuard = true;
    var pageHandler = window.handleSkillsPanelData;
    window.handleSkillsPanelData = function (data) {
      if (window.SkillsPanel && typeof window.SkillsPanel.isOpen === 'function' && !window.SkillsPanel.isOpen()) return;
      return pageHandler(data);
    };
  }
  // The menu in launcher 0.2.5 closes on its own key (F3) and on Esc, and the
  // press that opened it (F3, or the Esc taps closing Skyrim's Tab menu) can
  // reach the page right after focus moves, closing it at once. Swallow those
  // for a moment after opening (its handler skips prevented events).
  if (window.SkillsPanel && !window.__obSkillsKeyGuard && typeof window.openSkillsPanel === 'function') {
    window.__obSkillsKeyGuard = true;
    var openedAt = 0;
    var pageOpen = window.openSkillsPanel;
    window.openSkillsPanel = function () { openedAt = Date.now(); return pageOpen.apply(this, arguments); };
    if (typeof window.SkillsPanel.open === 'function') {
      var panelOpen = window.SkillsPanel.open;
      window.SkillsPanel.open = function () { openedAt = Date.now(); return panelOpen.apply(this, arguments); };
    }
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', function (event) {
        if (!window.SkillsPanel || typeof window.SkillsPanel.isOpen !== 'function' || !window.SkillsPanel.isOpen()) return;
        if (event.repeat || Date.now() - openedAt < 400) event.preventDefault();
      }, true);
    }
  }
  if (window.SkillsPanel || !ui || !ui.js) return;
  var style = document.createElement('style');
  style.textContent = ui.css || '';
  document.head.appendChild(style);
  if (!document.getElementById('skills-panel')) {
    var box = document.createElement('div');
    box.id = 'skills-panel';
    box.setAttribute('aria-hidden', 'true');
    document.body.appendChild(box);
  }
  var script = document.createElement('script');
  script.textContent = ui.js;
  document.body.appendChild(script);
  var previous = window.handlePlayerShortcutKey;
  window.handlePlayerShortcutKey = function (action) {
    if (action === 'skills:open') {
      if (typeof window.openSkillsPanel === 'function') window.openSkillsPanel();
      return;
    }
    if (typeof previous === 'function') return previous(action);
  };
})`;

const { DUMMY_CHECK } = require('./core/training-dummies');

const UPDATE_OWNER_SNIPPET = `
  ctx.state.obProg = ctx.state.obProg || { sentAt: null, ui: null, uiAt: null };
  if (ctx.value && ctx.value.ui) ctx.state.obProg.ui = ctx.value.ui;
  if (ctx.value && ctx.value.sentAt !== ctx.state.obProg.uiAt && ctx.state.obProg.ui && ctx.sp && ctx.sp.browser && ctx.sp.browser.executeJavaScript) {
    ctx.state.obProg.uiAt = ctx.value.sentAt;
    try {
      ctx.sp.browser.executeJavaScript(${JSON.stringify(CEF_INJECTOR)} + '(' + JSON.stringify(ctx.state.obProg.ui) + ')');
    } catch (e) {}
  }
  // The skill system's character level is the one load screens and the skills
  // menu show. Put back every few seconds: a game load (SkyMP loads the
  // character after login) resets it to the save's level.
  if (ctx.value && ctx.value.level && ctx.sp && typeof ctx.sp.setActorLevel === 'function') {
    var obLvNow = Date.now();
    if (!ctx.state.obProg.levelAt || obLvNow - ctx.state.obProg.levelAt > 3000) {
      ctx.state.obProg.levelAt = obLvNow;
      try { ctx.sp.setActorLevel(0x14, ctx.value.level); } catch (e) {}
    }
  }
  // Max Health, Magicka, Stamina and jump height: a game load puts the
  // save's values back (the bars dropped and Acrobatics stopped raising jumps
  // until the next sync). Checked every few seconds.
  if (ctx.value && ctx.value.av && ctx.value.sentAt === ctx.state.obProg.sentAt && ctx.sp && ctx.sp.Game) {
    var obBarNow = Date.now();
    if (!ctx.state.obProg.barsAt || obBarNow - ctx.state.obProg.barsAt > 3000) {
      ctx.state.obProg.barsAt = obBarNow;
      var obBarPlayer = ctx.sp.Game.getPlayer();
      var obBars = ['Health', 'Magicka', 'Stamina', 'JumpingBonus'];
      for (var obB = 0; obBarPlayer && obB < obBars.length; obB++) {
        var obWant = ctx.value.av[obBars[obB]];
        if (typeof obWant !== 'number') continue;
        try {
          if (Math.abs(obBarPlayer.getBaseActorValue(obBars[obB]) - obWant) > 0.5) obBarPlayer.setActorValue(obBars[obB], obWant);
        } catch (e) {}
      }
    }
  }
  if (ctx.value && ctx.value.sentAt !== ctx.state.obProg.sentAt && ctx.sp && ctx.sp.Game) {
    var obPlayer = ctx.sp.Game.getPlayer();
    if (obPlayer) {
      ctx.state.obProg.sentAt = ctx.value.sentAt;
      var obV = ctx.value;
      var obAv = obV.av || {};
      for (var obK in obAv) {
        try { obPlayer.setActorValue(obK, obAv[obK]); } catch (e) {}
      }
      var obPerks = obV.perks || [];
      for (var obI = 0; obI < obPerks.length; obI++) {
        try {
          var obPerk = ctx.sp.Perk.from(ctx.sp.Game.getFormEx(obPerks[obI]));
          if (obPerk && !obPlayer.hasPerk(obPerk)) obPlayer.addPerk(obPerk);
        } catch (e) {}
      }
      var obRemove = obV.removePerks || [];
      for (var obR = 0; obR < obRemove.length; obR++) {
        try {
          var obOld = ctx.sp.Perk.from(ctx.sp.Game.getFormEx(obRemove[obR]));
          if (obOld && obPlayer.hasPerk(obOld)) obPlayer.removePerk(obOld);
        } catch (e) {}
      }
      var obSpells = obV.spells || [];
      for (var obJ = 0; obJ < obSpells.length; obJ++) {
        try {
          var obSpell = ctx.sp.Spell.from(ctx.sp.Game.getFormEx(obSpells[obJ]));
          if (obSpell && !obPlayer.hasSpell(obSpell)) obPlayer.addSpell(obSpell, false);
        } catch (e) {}
      }
      var obStore = ${CLIENT_STORE};
      obStore.oathboundProgression = { ready: true, sentAt: obV.sentAt, tracked: obV.tracked || { perks: [], spells: [] }, lastReport: null };
    }
  }
`;

/**
 * Event source: mod forms the player has (every 4 s, only on change), and
 * combat/magic activity for EXP. Reports only; the server decides.
 */
const REPORT_SNIPPET = `
  var obStoreOf = function () { return ${CLIENT_STORE}; };
  var obLastScan = 0;
  ctx.sp.on('update', function () {
    var now = Date.now();
    if (now - obLastScan < 4000) return;
    obLastScan = now;
    try {
      var st = obStoreOf().oathboundProgression;
      if (!st || !st.ready) return;
      var player = ctx.sp.Game.getPlayer();
      if (!player) return;
      var perks = [], spells = [], unresolved = [];
      var tp = (st.tracked && st.tracked.perks) || [];
      for (var i = 0; i < tp.length; i++) {
        var pf = ctx.sp.Game.getFormEx(tp[i]);
        var p = pf ? ctx.sp.Perk.from(pf) : null;
        if (!p) { unresolved.push(tp[i]); continue; }
        if (player.hasPerk(p)) perks.push(tp[i]);
      }
      var ts = (st.tracked && st.tracked.spells) || [];
      for (var j = 0; j < ts.length; j++) {
        var sf = ctx.sp.Game.getFormEx(ts[j]);
        var s = sf ? ctx.sp.Spell.from(sf) : null;
        if (!s) { unresolved.push(ts[j]); continue; }
        if (player.hasSpell(s)) spells.push(ts[j]);
      }
      var key = perks.join(',') + '|' + spells.join(',');
      if (key === st.lastReport) return;
      st.lastReport = key;
      ctx.sendEvent({ kind: 'mods', sentAt: st.sentAt, perks: perks, spells: spells, unresolved: unresolved });
    } catch (e) {}
  });

  // Replaces Skyrim's own Skills screen (Tab → Skills, "StatsMenu") with the
  // OATHBOUND skills menu. The client hides the page while the Tab menu or
  // StatsMenu is open, so both are closed first (Esc, only while one of them
  // is actually open — Esc in the open world would bring up the pause menu),
  // then the F3 menu opens. Gives up after 3 s so it can never loop.
  var obRedirect = null;
  ctx.sp.on('menuOpen', function (e) {
    if (e && e.name === 'StatsMenu') obRedirect = { since: Date.now(), lastTap: 0 };
  });
  ctx.sp.on('update', function () {
    if (!obRedirect) return;
    var now = Date.now();
    if (now - obRedirect.since > 3000) { obRedirect = null; return; }
    try {
      var stats = ctx.sp.Ui.isMenuOpen('StatsMenu');
      var tween = ctx.sp.Ui.isMenuOpen('TweenMenu');
      if (stats || tween) {
        if (now - obRedirect.lastTap > 150) {
          obRedirect.lastTap = now;
          ctx.sp.Input.tapKey(1);
        }
        return;
      }
      obRedirect = null;
      var br = ctx.sp.browser;
      if (br && br.executeJavaScript) {
        if (br.setVisible) br.setVisible(true);
        if (br.setFocused) br.setFocused(true);
        br.executeJavaScript('window.handlePlayerShortcutKey && window.handlePlayerShortcutKey("skills:open")');
      }
    } catch (err) { obRedirect = null; }
  });

  var obOneHand = function (w) {
    if (!w) return false;
    var t = w.getWeaponType();
    return t >= 1 && t <= 4;
  };
${DUMMY_CHECK}
  ctx.sp.on('hit', function (e) {
    try {
      var player = ctx.sp.Game.getPlayer();
      // Skyrim Platform names it \`aggressor\` (older builds: \`agressor\`).
      var attacker = e.aggressor || e.agressor;
      if (!player || !attacker || !e.target) return;
      var pid = player.getFormID();
      var from = attacker.getFormID();
      var to = e.target.getFormID();
      if (from === pid && to !== pid) {
        var victim = ctx.sp.Actor.from(e.target);
        var dummy = false;
        if (!victim) {
          // Training dummies are objects, not actors.
          dummy = isDummy(e.target);
          if (!dummy) return;
        }
        var left = player.getEquippedWeapon(true);
        var right = player.getEquippedWeapon(false);
        var w = e.source ? ctx.sp.Weapon.from(e.source) : null;
        var type;
        if (w) type = w.getWeaponType();
        else if (!e.source && !left && !right) type = 0;
        else return;
        var hitReport = { kind: 'hit', weaponType: type, dual: obOneHand(left) && obOneHand(right), power: !!e.isPowerAttack };
        if (dummy) hitReport.dummy = true;
        else {
          try { hitReport.level = victim.getLevel(); } catch (err) {}
          if (player.isSneaking && player.isSneaking()) hitReport.sneak = true;
        }
        ctx.sendEvent(hitReport);
      } else if (to === pid && from !== pid) {
        if (e.isHitBlocked) { ctx.sendEvent({ kind: 'block' }); return; }
        var body = player.getWornForm(0x4);
        var armor = body ? ctx.sp.Armor.from(body) : null;
        ctx.sendEvent({ kind: 'struck', weightClass: armor ? armor.getWeightClass() : -1 });
      }
    } catch (err) {}
  });
  // Movement and the game's own counters: distance sprinted and
  // sneaked (reported every 600 units), jumps, and the "Locks Picked",
  // "Pockets Picked", "Potions Mixed", "Poisons Mixed" and "Magic Items Made" stats (reported as
  // they go up; the first read of a session is the baseline).
  var obMove = { last: null, run: 0, sneak: 0, jumping: false, stats: null, statAt: 0 };
  var obStatKinds = [['Locks Picked', 'lockpick'], ['Pockets Picked', 'pickpocket'], ['Potions Mixed', 'potion'], ['Poisons Mixed', 'potion'], ['Magic Items Made', 'enchant']];
  ctx.sp.on('update', function () {
    try {
      var player = ctx.sp.Game.getPlayer();
      if (!player) return;
      var jumping = !!player.getAnimationVariableBool('bInJumpState');
      if (jumping && !obMove.jumping) ctx.sendEvent({ kind: 'jump' });
      obMove.jumping = jumping;
      var now = Date.now();
      var x = player.getPositionX(), y = player.getPositionY();
      if (obMove.last) {
        var d = Math.sqrt((x - obMove.last[0]) * (x - obMove.last[0]) + (y - obMove.last[1]) * (y - obMove.last[1]));
        if (d < 2000) {
          if (player.isSneaking()) obMove.sneak += d;
          else if (player.isSprinting()) obMove.run += d;
        }
      }
      obMove.last = [x, y];
      if (obMove.run >= 600) { obMove.run = 0; ctx.sendEvent({ kind: 'run' }); }
      if (obMove.sneak >= 600) { obMove.sneak = 0; ctx.sendEvent({ kind: 'sneak' }); }
      if (now - obMove.statAt < 3000) return;
      obMove.statAt = now;
      var stats = {};
      for (var i = 0; i < obStatKinds.length; i++) stats[obStatKinds[i][0]] = Number(ctx.sp.Game.queryStat(obStatKinds[i][0])) || 0;
      if (obMove.stats) {
        for (var j = 0; j < obStatKinds.length; j++) {
          var name = obStatKinds[j][0];
          if (stats[name] > obMove.stats[name]) ctx.sendEvent({ kind: obStatKinds[j][1] });
        }
      }
      obMove.stats = stats;
    } catch (err) {}
  });

  // Live status for the skills menu's Status tab: the bars, carry weight and
  // speed as the game has them (buffs, potions and gear included), and the
  // game's own Active Effects list. Sent to the page once a second.
  var obFx = { at: 0, sent: '' };
  ctx.sp.on('update', function () {
    var now = Date.now();
    if (now - obFx.at < 1000) return;
    obFx.at = now;
    try {
      var player = ctx.sp.Game.getPlayer();
      if (!player || !ctx.sp.browser || !ctx.sp.browser.executeJavaScript) return;
      var bar = function (av) { return [Math.round(player.getActorValue(av)), Math.round(player.getActorValueMax(av))]; };
      var effects = typeof ctx.sp.getPlayerEffects === 'function' ? ctx.sp.getPlayerEffects() : [];
      for (var i = 0; i < effects.length; i++) effects[i].left = Math.round(effects[i].left);
      var live = {
        health: bar('Health'), magicka: bar('Magicka'), stamina: bar('Stamina'),
        carry: Math.round(player.getActorValue('CarryWeight')),
        speed: Math.round(player.getActorValue('SpeedMult')),
        effects: effects
      };
      var json = JSON.stringify(live);
      if (json === obFx.sent) return;
      obFx.sent = json;
      ctx.sp.browser.executeJavaScript('window.handleLiveStatus && window.handleLiveStatus(' + json + ')');
    } catch (err) {}
  });

  ctx.sp.on('spellCast', function (e) {
    try {
      var player = ctx.sp.Game.getPlayer();
      if (!player || !e.caster || e.caster.getFormID() !== player.getFormID()) return;
      var spell = e.spell ? ctx.sp.Spell.from(e.spell) : null;
      if (!spell) return;
      var effect = spell.getNthEffectMagicEffect(0);
      if (!effect) return;
      // getAssociatedSkill is latent: it returns a Promise of the school name.
      var spellId = spell.getFormID();
      var sendSchool = function (school) {
        if (school && typeof school === 'string') ctx.sendEvent({ kind: 'cast', school: school, spell: spellId });
      };
      var pending = effect.getAssociatedSkill();
      if (pending && typeof pending.then === 'function') pending.then(sendSchool, function () {});
      else sendSchool(pending);
    } catch (err) {}
  });
`;

/** Forwards new panel data to the CEF menu (dedupe by sentAt). */
// The property keeps its last value with the character, so at login the
// client sees the last session's menu as "new". It is only handed to a menu
// the player has open (any launcher), so it can never open the menu without
// focus. Every new value is delivered: dropping the first one seen (an
// earlier attempt) also dropped the answer to the first F3 of a session, so
// the menu never filled in.
const PANEL_UPDATE_OWNER_SNIPPET = `
  if (ctx.value && ctx.value.sentAt !== ctx.state.skillsPanelSentAt && ctx.sp && ctx.sp.browser && ctx.sp.browser.executeJavaScript) {
    ctx.state.skillsPanelSentAt = ctx.value.sentAt;
    ctx.sp.browser.executeJavaScript('window.SkillsPanel && typeof window.SkillsPanel.isOpen === "function" && window.SkillsPanel.isOpen() && window.handleSkillsPanelData && window.handleSkillsPanelData(' + JSON.stringify(ctx.value) + ')');
  }
`;

// ─────────────────────────────────────────────────────────────────────────────
// Dependencies (injectable for tests)
// ─────────────────────────────────────────────────────────────────────────────

let _deps = null;

/**
 * false while testing (owner, 2026-12-29): skills and classes change as often
 * as one likes, and those changes don't count once this is true again.
 */
const CHANGE_WAITS = false;

function _defaultDeps() {
  return {
    db: require('./database'),
    commands: require('./commands'),
    admin: require('./admin-service'),
    mp: () => (typeof mp !== 'undefined' ? mp : null),
    logger: console,
    now: () => Date.now(),
    changeWaits: CHANGE_WAITS,
    random: Math.random,
    giveItem: (o) => require('./core/transaction-service').giveItem(o),
    trackedPlugins: progressionForms.parseTrackedPlugins(process.env.SKILLS_TRACKED_PLUGINS),
    // The temple the actor stands in (mastery changes), or null.
    templeAt: (actorId) => templeAt(actorId),
    // Perks of the character's holdstone ranks (core/rank-kits.js).
    rankPerksOf: (characterId) => {
      try { return require('./holdstone-service').rankPerksOf(characterId); } catch { return []; }
    },
    // Shamanism cap from the Skaal Village stone (0 = not open), and which casts feed it.
    shamanismCapOf: (characterId) => {
      try { return require('./skaal-magic-service').capOf(characterId); } catch { return 0; }
    },
    isShamanSpell: (formId) => {
      try { return require('./skaal-magic-service').isShamanSpell(formId); } catch { return false; }
    },
    // Triumvirate's Druid spells feed Nature, not the vanilla school they are filed under.
    isNatureSpell: (formId) => {
      try { return require('./core/nature-magic').isNatureSpell(formId); } catch { return false; }
    },
    // Spells staff give with /spellgive: searched by name in the loaded plugins.
    spells: defaultSpellDeps(),
    // Shaman spells for staff tests without the Skaal (null tier = end the test).
    skaalTest: (characterId, topTier) => require('./skaal-magic-service').setTestShaman(characterId, topTier)
  };
}

function configure(overrides = {}) {
  _deps = { ...(_deps || _defaultDeps()), ...overrides };
  return _deps;
}

function deps() {
  return _deps || configure();
}

// ─────────────────────────────────────────────────────────────────────────────
// Catalog of perks/spells (built once at boot from the server's plugins)
// ─────────────────────────────────────────────────────────────────────────────

const EMPTY_CATALOG = Object.freeze({
  perkByEditorId: new Map(),
  tracked: new Map(),
  globalByDesc: new Map(),
  missingPerks: [],
  missingPlugins: [],
  errors: []
});

let _catalog = EMPTY_CATALOG;
let _trackedLists = { perks: [], spells: [] };

function setCatalog(catalog) {
  _catalog = catalog || EMPTY_CATALOG;
  const perks = [];
  const spells = [];
  for (const [id, t] of _catalog.tracked) (t.kind === 'perk' ? perks : spells).push(id);
  _trackedLists = { perks, spells };
}

async function loadCatalog() {
  const d = deps();
  const api = d.mp();
  const catalog = await progressionForms.buildCatalogFromServer(api, {
    trackedPlugins: d.trackedPlugins,
    perkEditorIds: [...new Set([...trees.allPerkEditorIds(), ...gearTiers.allTierPerks(), ...rankKits.allPerkEditorIds()])],
    log: (m) => d.logger.log(m)
  });
  setCatalog(catalog);
  d.logger.log(`[skills] ${catalog.perkByEditorId.size} tree perks resolved, ${catalog.tracked.size} mod perks/spells tracked (${d.trackedPlugins.join(', ')}).`);
  if (catalog.missingPerks.length) d.logger.warn(`[skills] Tree perks not found in Skyrim.esm / Oathbound_Misc.esp: ${catalog.missingPerks.join(', ')}`);
  if (catalog.missingPlugins.length) d.logger.warn(`[skills] Tracked plugins not in the load order: ${catalog.missingPlugins.join(', ')}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Per-character state (cache; the service is the only writer)
// ─────────────────────────────────────────────────────────────────────────────

/** characterId → state */
const _states = new Map();
/** characterId → Promise chain, so two awards never race on the same row */
const _locks = new Map();
/** `${characterId}:${skill}` → last award time */
const _lastAward = new Map();

function _withLock(characterId, fn) {
  const prev = _locks.get(characterId) || Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  _locks.set(characterId, tail);
  tail.then(() => { if (_locks.get(characterId) === tail) _locks.delete(characterId); });
  return next;
}

function _parseJson(text, fallback) {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : fallback;
  } catch {
    return fallback;
  }
}

async function loadState(characterId) {
  if (_states.has(characterId)) return _states.get(characterId);
  const { db } = deps();
  const [prog, rows, nodes, forms, swaps] = await Promise.all([
    db.query('SELECT * FROM character_progression WHERE character_id = ?', [characterId]),
    db.query('SELECT skill_code, slot, exp, legendary, legendary_bonus, trained_by FROM character_skills WHERE character_id = ?', [characterId]),
    db.query('SELECT skill_code, node_code FROM character_skill_nodes WHERE character_id = ?', [characterId]),
    db.query('SELECT form_kind, form_desc FROM character_mod_forms WHERE character_id = ?', [characterId]),
    db.query('SELECT swapped_at FROM character_mastery_swaps WHERE character_id = ? ORDER BY swapped_at', [characterId])
  ]);
  const p = prog[0] || null;
  const added = p ? _parseJson(p.attr_added, {}) : {};
  const state = {
    characterId,
    progression: p ? {
      raceKey: p.race_key,
      isFemale: Boolean(p.is_female),
      base: skills.normalizeAttributes(_parseJson(p.attr_base, {})),
      spent: skills.normalizeAttributes(added.spent || {}),
      staff: skills.normalizeAttributes(added.staff || {}),
      magicUnlocked: Boolean(p.magic_unlocked),
      enchantingUnlocked: Boolean(p.enchanting_unlocked),
      soulExp: Number(p.soul_exp) || 0,
      soulLegendary: Boolean(p.soul_legendary),
      classCode: p.class_code || null,
      // null until the first class: that one starts no wait.
      classSwaps: p.class_swaps ? _parseJson(p.class_swaps, []) : null
    } : null,
    skills: new Map(rows.map(r => [r.skill_code, {
      skill_code: r.skill_code,
      slot: r.slot,
      exp: Number(r.exp) || 0,
      legendary: Boolean(r.legendary),
      legendaryBonus: r.legendary_bonus || null,
      trainedBy: r.trained_by == null ? null : Number(r.trained_by)
    }])),
    nodes: new Map(),
    modForms: new Set(forms.map(f => `${f.form_kind}|${f.form_desc}`)),
    swaps: (Array.isArray(swaps) ? swaps : []).map(r => new Date(r.swapped_at).getTime()).filter(Number.isFinite)
  };
  for (const n of nodes) {
    if (!state.nodes.has(n.skill_code)) state.nodes.set(n.skill_code, new Set());
    state.nodes.get(n.skill_code).add(n.node_code);
  }
  _states.set(characterId, state);
  await applyShamanism(state);
  await applyMagic(state);
  return state;
}

/**
 * Magic is apart from the masteries: once spellcasting is learned every
 * school is the character's, each to 99. A school taken as a mastery before
 * this rule is set aside, so it frees that slot and keeps its EXP.
 */
async function applyMagic(state) {
  if (!magicUnlockedOf(state)) return;
  for (const skill of skills.SKILLS) {
    if (!skills.isMagicSchool(skill.code)) continue;
    let row = state.skills.get(skill.code);
    if (!row) {
      await insertSkill(state, skill.code, 'secondary');
      row = state.skills.get(skill.code);
    } else if (row.slot === 'primary') {
      await deps().db.query('UPDATE character_skills SET slot = ? WHERE character_id = ? AND skill_code = ?', ['secondary', state.characterId, skill.code]);
      row.slot = 'secondary';
    }
    row.extra = true;
    row.capOverride = skills.MAX_EARNED_LEVEL;
  }
}

const SHAMANISM = 'shamanism';

/** Opens or closes Shamanism and sets its cap from the Skaal stone. EXP is never lost. */
async function applyShamanism(state) {
  let cap = 0;
  try { cap = Math.max(0, Math.floor(Number(deps().shamanismCapOf(state.characterId)) || 0)); } catch { cap = 0; }
  let row = state.skills.get(SHAMANISM);
  if (cap > 0 && !row) {
    await insertSkill(state, SHAMANISM, 'secondary');
    row = state.skills.get(SHAMANISM);
  }
  if (!row) return;
  row.extra = cap > 0;
  if (cap > 0) row.capOverride = cap;
  else delete row.capOverride;
}

/** The Skaal stone changed for this character: new cap, re-sent if online. */
function refreshShamanism(characterId) {
  return _withLock(characterId, async () => {
    const state = _states.get(characterId);
    if (!state) return;
    await applyShamanism(state);
    const actorId = actorOf(characterId);
    if (actorId) pushToClient(actorId, state);
  });
}

function forget(characterId) {
  _states.delete(characterId);
  for (const key of _lastAward.keys()) if (key.startsWith(`${characterId}:`)) _lastAward.delete(key);
}

// ─────────────────────────────────────────────────────────────────────────────
// Derived view
// ─────────────────────────────────────────────────────────────────────────────

function soulLevelOf(state) {
  if (!state.progression) return 1;
  if (state.progression.soulLegendary) return skills.LEGENDARY_LEVEL;
  return skills.levelFromExp(state.progression.soulExp);
}

function attributesOf(state) {
  if (!state.progression) return null;
  const { base, spent, staff } = state.progression;
  const added = {};
  for (const key of skills.ATTRIBUTES) added[key] = spent[key] + staff[key];
  return skills.totalAttributes(base, added);
}

function characterLevelOf(state) {
  return skills.characterLevel([...state.skills.values()].map(skills.levelOfRow));
}

function attributePointsOf(state) {
  if (!state.progression) return 0;
  return skills.attributePointsAvailable({
    characterLevel: characterLevelOf(state),
    soulLevel: soulLevelOf(state),
    spent: skills.sumAdded(state.progression.spent)
  });
}

function nodesBought(state, skillCode) {
  return [...(state.nodes.get(skillCode) || [])];
}

/** What a teacher has opened to them, for core/skills.js. */
function openFlagsOf(state) {
  return { magicUnlocked: magicUnlockedOf(state), enchantingUnlocked: Boolean(state.progression && state.progression.enchantingUnlocked) };
}

/** @returns {Promise<{magic: boolean, enchanting: boolean}>} */
async function taughtOf(characterId) {
  const flags = openFlagsOf(await loadState(characterId));
  return { magic: flags.magicUnlocked, enchanting: flags.enchantingUnlocked };
}

function magicUnlockedOf(state) {
  return Boolean(state.progression && state.progression.magicUnlocked);
}

/** The character's row in a skill they have chosen (or staff made Legendary), else null. */
function rowOf(state, skillCode) {
  const row = state.skills.get(skillCode);
  if (!skills.isActiveRow(row)) return null;
  const skill = skills.getSkill(skillCode);
  if (skill && skill.restricted) return row.extra || row.legendary ? row : null;
  return skills.isOpenTo(skillCode, openFlagsOf(state)) || row.legendary ? row : null;
}

function masteredOf(state) {
  return skills.masteredCodes([...state.skills.values()]);
}

/** One skill as the F3 menu and /skills show it. */
/** Level of a skill as the menu shows it, 0 when it is not the character's. */
function levelIn(state, skillCode) {
  const row = rowOf(state, skillCode);
  return row ? skills.levelOfRow(row) : 0;
}

/** The character's class while both its skills are at Adept, or null. */
function classOf(state) {
  const klass = state.progression ? classes.getClass(state.progression.classCode) : null;
  return klass && classes.isOpen(klass, (code) => levelIn(state, code)) ? klass : null;
}

/** How long until skills or the class may change again (core/skills.js swapCooldown). */
function waitAfter(swaps, now) {
  return skills.swapCooldown(deps().changeWaits ? swaps || [] : [], now);
}

/** The Classes tab of the menu. */
function classesView(state, { atTemple, free }) {
  const levelOf = (code) => levelIn(state, code);
  const now = deps().now();
  const wait = waitAfter(state.progression && state.progression.classSwaps, now);
  const current = classOf(state);
  return {
    current: current && { code: current.code, name: current.name, perk: current.perk, gear: classes.gearText(current) },
    level: classes.LEVEL,
    atTemple: Boolean(atTemple || free),
    canChange: Boolean(free || (atTemple && wait.ok)),
    nextAt: wait.ok ? null : wait.nextAt,
    groups: classes.GROUPS.map((g) => ({
      code: g.code,
      needs: classes.requirements(g.needs, levelOf),
      classes: g.classes.map((k) => {
        const own = k.needs ? classes.requirements(k.needs, levelOf) : null;
        return {
          code: k.code, name: k.name, perk: k.perk, gear: classes.gearText(k),
          open: classes.isOpen(classes.getClass(k.code), levelOf),
          needs: own && own[0].name
        };
      })
    }))
  };
}

/** Takes a class, or changes it, at a temple. Staff need neither the temple nor the wait. */
function chooseClass(characterId, actorId, code) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    const klass = classes.getClass(code);
    if (!state.progression || !klass) return { ok: false, message: 'Unknown class.' };
    const p = state.progression;
    const current = classOf(state);
    if (current && current.code === klass.code) return { ok: false, message: `You already are ${articleFor(klass.name)} ${klass.name}.` };
    if (!classes.isOpen(klass, (c) => levelIn(state, c))) return { ok: false, message: `${klass.name} needs two skills at Adept.` };
    const now = deps().now();
    const free = isStaffWith(actorId);
    if (!free) {
      if (!deps().templeAt(actorId)) return { ok: false, code: 'no_temple', message: 'Classes are taken at a temple. Go inside one and open this menu there.' };
      const cd = waitAfter(p.classSwaps, now);
      if (!cd.ok) return { ok: false, code: 'cooldown', message: `You changed your class recently. Come back in ${formatWait(cd.waitMs)}.` };
    }
    const swaps = p.classSwaps && !free && deps().changeWaits ? [...p.classSwaps, now] : p.classSwaps || [];
    await saveClass(state, klass.code, swaps);
    await audit(characterId, 'class', 'class', null, klass.code);
    refresh(characterId);
    return { ok: true, message: `You are now ${articleFor(klass.name)} ${klass.name}. ${klass.perk}` };
  });
}

/** How many pairs of skills are far enough for a class. */
function openGroups(state) {
  return classes.GROUPS.filter((g) => classes.isOpen(g, (code) => levelIn(state, code))).length;
}

async function saveClass(state, code, swaps) {
  await deps().db.query('UPDATE character_progression SET class_code = ?, class_swaps = ? WHERE character_id = ?',
    [code, swaps ? JSON.stringify(swaps.slice(-10)) : null, state.characterId]);
  state.progression.classCode = code;
  state.progression.classSwaps = swaps;
}

/** A class goes with the skills it is built on. */
async function dropClassWithoutSkills(state) {
  const klass = state.progression && classes.getClass(state.progression.classCode);
  if (!klass || classOf(state)) return '';
  await saveClass(state, null, state.progression.classSwaps);
  return ` You are no longer ${articleFor(klass.name)} ${klass.name}.`;
}

function skillView(state, skill, attributes) {
  const row = rowOf(state, skill.code);
  const locked = !row;
  const r = row || skills.implicitRow(skill.code);
  const mastered = r.slot === 'primary';
  const cap = skills.capOfRow(r);
  const progress = skills.progressOf(r.exp, { cap, legendary: r.legendary });
  const stored = nodesBought(state, skill.code);
  const reached = row && !row.implicit ? trees.reachedTier(progress.level) : -1;
  const picks = trees.picksOf(skill.code, stored);
  const lines = trees.linesOf(skill.code);
  const pathNames = new Map(trees.pathsOf(skill.code).map(p => [p.code, p.name]));
  const attrValue = attributes && skill.attribute ? attributes[skill.attribute] : null;
  const modifier = attrValue === null ? 0 : skills.attributeModifier(attrValue);
  return {
    code: skill.code,
    name: skill.name,
    practitioner: skill.practitioner || null,
    category: skill.category,
    description: skill.description,
    earns: skill.earns || null,
    locked,
    practised: Boolean(row && !row.implicit),
    mastered,
    slot: mastered ? 'primary' : 'secondary',
    cap,
    level: progress.level,
    tier: progress.tier,
    exp: progress.exp,
    into: progress.into,
    needed: progress.needed,
    legendary: r.legendary,
    legendaryBonus: r.legendaryBonus || null,
    attribute: skill.attribute,
    attributeName: skills.ATTRIBUTE_NAMES[skill.attribute] || null,
    attributeValue: attrValue,
    modifier,
    effectiveLevel: attributes ? skills.effectiveLevel(skill.code, r, attributes) : progress.level,
    pendingPicks: row && !row.implicit ? trees.pendingPicks(skill.code, progress.level, stored).length : 0,
    tiers: lines.map((line, i) => ({
      name: skills.TIERS[i].name,
      minLevel: skills.TIERS[i].min,
      line,
      reached: reached >= i,
      // Beyond Adept only for a mastery.
      open: mastered || r.legendary || i <= skills.tierIndex(r.extra ? cap : skills.ADEPT_CAP),
      chosen: picks[i],
      picks: trees.pickOptions(skill.code, i).map(n => ({ code: n.code, name: n.name, effect: n.effect, path: (pathNames.get(n.path) || '') }))
    }))
  };
}

/** Everything the F3 menu and /skills need. Pure read of the cache. */
function buildProfile(state, { atTemple = false, free = false } = {}) {
  const attributes = attributesOf(state);
  const soulLevel = soulLevelOf(state);
  // Only the skills the character chose; the rest do not exist for them.
  const list = skills.SKILLS.filter(skill => rowOf(state, skill.code)).map(skill => skillView(state, skill, attributes));
  const available = skills.SKILLS
    .filter(skill => !rowOf(state, skill.code) && skills.isChoosable(skill.code) && skills.isOpenTo(skill.code, openFlagsOf(state)))
    .map(skill => skill.code);
  const mastered = masteredOf(state);
  const cooldown = waitAfter(state.swaps, deps().now());

  return {
    chosen: Boolean(state.progression),
    race: state.progression ? (skills.RACES[state.progression.raceKey] || {}).name || state.progression.raceKey : null,
    characterLevel: characterLevelOf(state),
    attributePoints: attributePointsOf(state),
    attributes: attributes ? skills.ATTRIBUTES.map(key => ({
      key,
      name: skills.ATTRIBUTE_NAMES[key],
      value: attributes[key],
      base: state.progression.base[key],
      modifier: skills.attributeModifier(attributes[key]),
      governs: skills.governedSkills(key).map(code => skills.getSkill(code).name)
    })) : [],
    soul: {
      level: soulLevel,
      tier: skills.tierOf(soulLevel).name,
      ...skills.progressOf(state.progression ? state.progression.soulExp : 0, { legendary: Boolean(state.progression && state.progression.soulLegendary) }),
      expBonusPct: skills.soulExpBonusPct(soulLevel),
      attributeBonus: skills.soulAttributeBonus(soulLevel)
    },
    magicUnlocked: magicUnlockedOf(state),
    stats: attributes ? skills.derivedStats(attributes) : null,
    masteries: {
      max: skills.MAX_MASTERIES,
      skills: mastered,
      free: Math.max(0, skills.MAX_MASTERIES - mastered.length),
      atTemple: Boolean(atTemple),
      canSwapNow: cooldown.ok,
      nextSwapAt: cooldown.ok ? null : cooldown.nextAt,
      cooldownDays: skills.SWAP_COOLDOWN_DAYS
    },
    classes: state.progression ? classesView(state, { atTemple, free }) : null,
    skills: list,
    available
  };
}

/** Catalog of choosable skills for the F3 start screen. Enchanting is not in it until it is taught. */
function choiceCatalog(state) {
  return skills.CATEGORIES.map(category => ({
    category,
    name: skills.CATEGORY_NAMES[category],
    skills: skills.skillsInCategory(category).filter(s => s.code !== skills.TAUGHT_SKILL || openFlagsOf(state).enchantingUnlocked).map(s => ({
      code: s.code,
      name: s.name,
      practitioner: s.practitioner || null,
      attribute: skills.ATTRIBUTE_NAMES[s.attribute] || null,
      description: s.description,
      earns: s.earns || null
    }))
  }));
}

// ─────────────────────────────────────────────────────────────────────────────
// Client sync
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The F3 menu's own files, sent once per session to clients whose launcher
 * predates the menu (see CEF_INJECTOR). null when they cannot be read.
 */
let _uiBundle = null;
/** actorIds that already received the UI bundle this session */
const _uiSent = new Set();

function loadUiBundle(dir = path.resolve(__dirname, '..', 'ui')) {
  try {
    const js = fs.readFileSync(path.join(dir, 'skills-panel.js'), 'utf8');
    const m = /const PANEL_VERSION = (\d+);/.exec(js);
    _uiBundle = {
      js,
      css: fs.readFileSync(path.join(dir, 'skills-panel.css'), 'utf8'),
      version: m ? Number(m[1]) : 1
    };
  } catch (err) {
    _uiBundle = null;
    deps().logger.warn(`[skills] skills-panel.js/.css not found in ${dir}: players with an older launcher will not get the skills menu (${err.message}).`);
  }
  return _uiBundle;
}

/** characterId → perks sent last time (to remove ones staff took away) */
const _sentPerks = new Map();
/** actorId → characterId synced this session */
const _synced = new Map();

function buildClientPayload(state) {
  const perkIds = new Set();
  const spellIds = new Set();
  let av = {};

  if (state.progression) {
    const attributes = attributesOf(state);
    const rows = Object.fromEntries([...state.skills.entries()]);
    av = { ...skills.vanillaSkillValues(rows, attributes, openFlagsOf(state)), ...skills.derivedStats(attributes) };
    // Tier lines and picks: from practised skills only (the first EXP gives
    // the Novice line).
    for (const row of state.skills.values()) {
      if (!skills.isActiveRow(row)) continue;
      const level = skills.levelOfRow(row);
      const stored = nodesBought(state, row.skill_code);
      for (const code of trees.ownedNodes(row.skill_code, level, stored)) {
        const node = trees.findNode(row.skill_code, code);
        const id = node && node.perk ? _catalog.perkByEditorId.get(node.perk) : null;
        if (id) perkIds.add(id);
      }
      for (const [k, v] of Object.entries(trees.statBonuses(row.skill_code, level, stored))) av[k] = (av[k] || 0) + v;
    }
    av.Magicka = (av.Magicka || 0) + skills.magickaBonus(rows, openFlagsOf(state));
    av.SpeedMult = Math.max(80, Math.min(140, av.SpeedMult || 100));
  }
  // Crafting recipe tiers follow the level, Novice included for everyone.
  for (const craft of Object.keys(gearTiers.CRAFT_SKILLS)) {
    const row = rowOf(state, craft);
    if (!row) continue;
    const attributes = attributesOf(state);
    for (const editorId of gearTiers.tierPerksFor(craft, skills.tierIndex(attributes ? skills.effectiveLevel(craft, row, attributes) : skills.levelOfRow(row)))) {
      const id = _catalog.perkByEditorId.get(editorId);
      if (id) perkIds.add(id);
    }
  }
  for (const editorId of deps().rankPerksOf(state.characterId) || []) {
    const id = _catalog.perkByEditorId.get(editorId);
    if (id) perkIds.add(id);
  }
  for (const key of state.modForms) {
    const i = key.indexOf('|');
    const kind = key.slice(0, i);
    const id = _catalog.globalByDesc.get(key.slice(i + 1).toLowerCase());
    if (!id) continue;
    (kind === 'perk' ? perkIds : spellIds).add(id);
  }

  const previous = _sentPerks.get(state.characterId) || new Set();
  const treePerkIds = new Set(_catalog.perkByEditorId.values());
  const removePerks = [...previous].filter(id => !perkIds.has(id) && treePerkIds.has(id));
  _sentPerks.set(state.characterId, perkIds);

  return {
    sentAt: deps().now(),
    level: characterLevelOf(state),
    av,
    perks: [...perkIds],
    removePerks,
    spells: [...spellIds],
    tracked: _trackedLists
  };
}

function pushToClient(actorId, state) {
  const api = deps().mp();
  if (!api || typeof api.set !== 'function') return;
  let maxHealth = 0;
  let maxMagicka = 0;
  try {
    const payload = buildClientPayload(state);
    maxHealth = Number(payload.av.Health) || 0;
    maxMagicka = Number(payload.av.Magicka) || 0;
    if (_uiBundle && !_uiSent.has(actorId)) {
      payload.ui = _uiBundle;
      _uiSent.add(actorId);
    }
    api.set(actorId, PROPERTY, payload);
    require('./gear-gate-service').recheck(actorId);
    itemRules.recheck(actorId);
  } catch (err) {
    deps().logger.error(`[skills] Could not send progression to 0x${actorId.toString(16)}:`, err.message);
  }
  syncMaxHealth(actorId, maxHealth);
  syncWeaponTokens(actorId, state);
  const klass = classOf(state);
  classService.sync(actorId, { characterId: state.characterId, code: klass && klass.code, maxMagicka });
}

/**
 * The server measures hit and spell damage against `maxHealth`: the same
 * Health the client gets in `av`, so the health bar and the server agree.
 * Without it the server used the plugin record (100) whatever the skills
 * gave. 0 = the record's. Not saved by the server: sent again at every login
 * with the progression.
 */
function syncMaxHealth(actorId, maxHealth) {
  const api = deps().mp();
  try {
    api.set(actorId, 'maxHealth', maxHealth);
  } catch (err) {
    deps().logger.warn(`[skills] Could not set maxHealth on 0x${actorId.toString(16)} (server too old?): ${err.message}`);
  }
}

/** Weapon skills the character owns: the value the client's tooltip uses + owned tree nodes. */
function weaponSkillsOf(state) {
  const out = {};
  if (!state.progression) return out;
  const attributes = attributesOf(state);
  for (const code of Object.keys(weaponDamage.WEAPON_SKILLS)) {
    const row = rowOf(state, code);
    if (!row) continue;
    out[code] = {
      value: attributes ? skills.effectiveLevel(code, row, attributes) : skills.levelOfRow(row),
      nodes: trees.ownedNodes(code, skills.levelOfRow(row), nodesBought(state, code)),
      bonusPct: trees.bonuses(code, skills.levelOfRow(row), nodesBought(state, code)).damage || 0
    };
  }
  return out;
}

/**
 * Sets the hidden weapon-skill token counts the server's damage formula reads
 * (core/weapon-damage.js), on the server's own copy of the inventory.
 */
function syncWeaponTokens(actorId, state) {
  const api = deps().mp();
  if (!api || typeof api.callPapyrusFunction !== 'function') return;
  for (const [baseId, want] of weaponDamage.tokenCounts(weaponSkillsOf(state))) {
    try {
      const have = Number(api.callPapyrusFunction('method', 'ObjectReference', 'GetItemCount', actorRef(actorId), [baseRef(baseId)])) || 0;
      if (have < want) api.callPapyrusFunction('method', 'ObjectReference', 'AddItem', actorRef(actorId), [baseRef(baseId), want - have, true]);
      else if (have > want) api.callPapyrusFunction('method', 'ObjectReference', 'RemoveItem', actorRef(actorId), [baseRef(baseId), have - want, true, null]);
    } catch (err) {
      deps().logger.error(`[skills] Could not set weapon skill token 0x${baseId.toString(16)} on 0x${actorId.toString(16)}:`, err.message);
    }
  }
}

/** Warns once at boot when server-settings.json lacks the weapon skill damage entries. */
function checkDamageSettings() {
  const api = deps().mp();
  if (!api || typeof api.getServerSettings !== 'function') return;
  try {
    if (!weaponDamage.settingsInstalled(api.getServerSettings())) {
      deps().logger.warn(`[skills] server-settings.json has no current "${weaponDamage.SETTINGS_KEY}": weapon skills do not raise hit damage. Run: node scripts/weapon-damage-settings.js --write`);
    }
  } catch (err) {
    deps().logger.warn('[skills] Could not read server settings:', err.message);
  }
}

/** Health, magicka and stamina left, 0..1, as the server has them. */
function vitalsOf(api, actorId) {
  try {
    const p = typeof api.get === 'function' ? api.get(actorId, 'percentages') : null;
    if (!p) return null;
    const pct = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : null);
    return { health: pct(p.health), magicka: pct(p.magicka), stamina: pct(p.stamina) };
  } catch {
    return null;
  }
}

function sendPanel(actorId, state, extra = {}) {
  const api = deps().mp();
  if (!api || typeof api.set !== 'function') return;
  try {
    let atTemple = false;
    try { atTemple = Boolean(deps().templeAt(actorId)); } catch { atTemple = false; }
    const profile = buildProfile(state, { atTemple, free: isStaffWith(actorId) });
    profile.vitals = vitalsOf(api, actorId);
    api.set(actorId, PANEL_PROPERTY, {
      sentAt: deps().now(),
      profile,
      catalog: choiceCatalog(state),
      ...extra
    });
  } catch (err) {
    deps().logger.error(`[skills] Could not send the skills menu to 0x${actorId.toString(16)}:`, err.message);
  }
}

/** Re-sends everything to the character's player, if online. */
function refresh(characterId) {
  const state = _states.get(characterId);
  if (!state) return;
  const actorId = actorOf(characterId);
  if (!actorId) return;
  pushToClient(actorId, state);
}

function actorOf(characterId) {
  const { commands } = deps();
  return typeof commands.getActiveActorByCharacterId === 'function' ? commands.getActiveActorByCharacterId(characterId) : null;
}

function characterOf(actorId) {
  const { commands } = deps();
  const data = typeof commands.getActiveCharacterData === 'function' ? commands.getActiveCharacterData(actorId) : null;
  return data && Number.isInteger(data.characterId) ? data : null;
}

function say(actorId, message) {
  const { commands } = deps();
  if (actorId && typeof commands.sendNotification === 'function') commands.sendNotification(actorId, message);
}

function sayTo(characterId, message) {
  const actorId = actorOf(characterId);
  if (actorId) say(actorId, message);
}

let _loading = new Set();

/** Login/logout detection by polling, like player-shortcuts-service. */
/** The spells the server has for them, to the player's game. */
function syncKnownSpells(actorId, force = false) {
  const api = deps().mp();
  if (!api || typeof api.callPapyrusFunction !== 'function') return;
  try { knownSpells.sync(api, actorId, { force }); } catch (err) {
    deps().logger.error(`[skills] Could not send the known spells of 0x${actorId.toString(16)}:`, err.message);
  }
}

async function tick() {
  const { commands } = deps();
  if (typeof commands.listActiveActorIds !== 'function') return;
  const present = new Set(commands.listActiveActorIds());
  for (const [actorId, characterId] of _synced) {
    const data = present.has(actorId) ? characterOf(actorId) : null;
    if (!data || data.characterId !== characterId) {
      _synced.delete(actorId);
      knownSpells.forget(actorId);
      classService.forget(actorId);
      _uiSent.delete(actorId);
      _sentPerks.delete(characterId);
      forget(characterId);
    }
  }
  for (const actorId of _synced.keys()) syncKnownSpells(actorId);
  for (const actorId of present) {
    if (_synced.has(actorId) || _loading.has(actorId)) continue;
    const data = characterOf(actorId);
    if (!data) continue;
    _loading.add(actorId);
    try {
      const state = await loadState(data.characterId);
      _synced.set(actorId, data.characterId);
      pushToClient(actorId, state);
      if (!state.progression) {
        say(actorId, 'Press K to choose the skills you will master.');
      }
    } catch (err) {
      deps().logger.error(`[skills] Could not load progression for character ${data.characterId}:`, err.message);
    } finally {
      _loading.delete(actorId);
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Writes
// ─────────────────────────────────────────────────────────────────────────────

async function audit(characterId, skillCode, action, amount = null, detail = null, byCharacterId = null) {
  try {
    await deps().db.query(
      'INSERT INTO skill_audit_log (character_id, skill_code, action, amount, detail, by_character_id) VALUES (?, ?, ?, ?, ?, ?)',
      [characterId, skillCode, action, amount, detail ? String(detail).slice(0, 255) : null, byCharacterId]
    );
  } catch (err) {
    deps().logger.error('[skills] audit failed:', err.message);
  }
}

function _addedJson(p) {
  return JSON.stringify({ spent: p.spent, staff: p.staff });
}

async function saveProgression(state) {
  const p = state.progression;
  await deps().db.query(
    `UPDATE character_progression
        SET attr_added = ?, magic_unlocked = ?, soul_exp = ?, soul_legendary = ?
      WHERE character_id = ?`,
    [_addedJson(p), p.magicUnlocked ? 1 : 0, p.soulExp, p.soulLegendary ? 1 : 0, state.characterId]
  );
}

/**
 * Race/sex from the character's appearance in SkyMP, for the base attributes.
 * @returns {{raceKey: string, isFemale: boolean}|null}
 */
function readRace(actorId) {
  const api = deps().mp();
  if (!api || typeof api.get !== 'function') return null;
  let appearance = null;
  try { appearance = api.get(actorId, 'appearance'); } catch { appearance = null; }
  if (!appearance) return null;
  const raceKey = skills.raceKeyFromRaceId(appearance.raceId);
  return raceKey ? { raceKey, isFemale: Boolean(appearance.isFemale) } : null;
}

async function createProgression(state, { raceKey, isFemale }) {
  const base = skills.baseAttributes(raceKey, isFemale);
  const empty = skills.normalizeAttributes({});
  await deps().db.query(
    `INSERT INTO character_progression (character_id, race_key, is_female, attr_base, attr_added)
     VALUES (?, ?, ?, ?, ?)`,
    [state.characterId, raceKey, isFemale ? 1 : 0, JSON.stringify(base), JSON.stringify({ spent: empty, staff: empty })]
  );
  state.progression = {
    raceKey,
    isFemale,
    base,
    spent: { ...empty },
    staff: { ...empty },
    magicUnlocked: false,
    enchantingUnlocked: false,
    soulExp: 0,
    soulLegendary: false,
    classCode: null,
    classSwaps: null
  };
}

async function insertSkill(state, skillCode, slot, { trainedBy = null, exp = 0 } = {}) {
  await deps().db.query(
    'INSERT INTO character_skills (character_id, skill_code, slot, exp, trained_by) VALUES (?, ?, ?, ?, ?)',
    [state.characterId, skillCode, slot, exp, trainedBy]
  );
  state.skills.set(skillCode, { skill_code: skillCode, slot, exp, legendary: false, legendaryBonus: null, trainedBy });
}

/**
 * F3 start: creates the progression (base attributes from the character's
 * race and sex) and the first masteries, 1 to 3 skills. Older menus send
 * {profession, combat, armor}; that is read as three masteries.
 */
function chooseStart(characterId, actorId, choice) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    if (state.progression && masteredOf(state).length) {
      return { ok: false, message: 'You already chose. Fill an empty choice from the menu, or change one at a temple.' };
    }
    const c = choice || {};
    const codes = Array.isArray(c.skills) ? c.skills : [c.profession, c.combat, c.armor].filter(Boolean);
    const valid = skills.validateMasteryPicks(codes, openFlagsOf(state));
    if (!valid.ok) return valid;
    if (!state.progression) {
      const race = readRace(actorId);
      if (!race) return { ok: false, message: 'Your race could not be read. Ask staff for help.' };
      await createProgression(state, race);
    }
    for (const code of valid.skills) await setMastered(state, code, true);
    await audit(characterId, 'start', 'choose', null, valid.skills.join(','));
    refresh(characterId);
    const names = valid.skills.map(code => skills.getSkill(code).name).join(', ');
    return { ok: true, message: `You begin your path: ${names}.` };
  });
}

/** Writes the mastered flag (slot) of a skill, creating its row if needed. */
async function setMastered(state, skillCode, on) {
  const slot = on ? 'primary' : 'secondary';
  const row = state.skills.get(skillCode);
  if (row) {
    await deps().db.query('UPDATE character_skills SET slot = ? WHERE character_id = ? AND skill_code = ?', [slot, state.characterId, skillCode]);
    row.slot = slot;
  } else {
    await insertSkill(state, skillCode, slot);
  }
}

/** Masters a skill in a free slot (no temple, no cooldown). */
function masterSkill(characterId, skillCode) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    if (!state.progression) return { ok: false, message: 'Choose your first masteries first (K).' };
    const skill = skills.getSkill(skillCode);
    const can = skills.canMaster([...state.skills.values()], skill ? skill.code : skillCode, openFlagsOf(state));
    if (!can.ok) return can;
    await setMastered(state, skill.code, true);
    await audit(characterId, skill.code, 'master');
    refresh(characterId);
    return { ok: true, message: `You take up ${skill.name}.` };
  });
}

/** Older menus: "choose a school". Every school is open once magic is. */
async function chooseMagic(characterId, school) {
  const skill = skills.getSkill(school);
  if (!skill || !skills.isMagicSchool(skill.code)) return { ok: false, message: 'Choose a school of magic.' };
  const state = await loadState(characterId);
  if (!magicUnlockedOf(state)) return { ok: false, code: 'magic_locked', message: skills.MAGIC_LOCKED_MESSAGE };
  return { ok: true, message: `${skill.name} is open to you, like every school of magic.` };
}

/** skyrim id of each temple's interior cell → temple (data/temple-data.json). */
let _templeCells = null;

/** The temple the actor stands in, or null. */
function templeAt(actorId) {
  const api = deps().mp();
  if (!api || typeof api.get !== 'function') return null;
  const { loadTempleData, skyrimIdFromDesc } = require('./core/temple-locator');
  if (!_templeCells) {
    _templeCells = new Map();
    try {
      for (const t of loadTempleData().temples) _templeCells.set(skyrimIdFromDesc(t.cellDesc), t);
    } catch (err) {
      deps().logger.warn('[skills] Could not read the temple list:', err.message);
    }
  }
  let loc = null;
  try { loc = api.get(actorId, 'locationalData'); } catch { loc = null; }
  if (!loc) return null;
  return _templeCells.get(skyrimIdFromDesc(loc.cellOrWorldDesc)) || null;
}

function formatWait(ms) {
  const hours = Math.max(1, Math.ceil(ms / 3600000));
  return hours > 48 ? `${Math.ceil(hours / 24)} days` : `${hours} hour${hours === 1 ? '' : 's'}`;
}

/**
 * Changes masteries at a temple: gives up one or more and may take another in
 * the same visit. Cooldown: core/skills.js swapCooldown.
 * @param {{release: string[], master?: string|null}} change
 */
function swapMastery(characterId, actorId, change) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    if (!state.progression) return { ok: false, message: 'Choose your first masteries first (K).' };
    const temple = actorId ? deps().templeAt(actorId) : null;
    if (!temple) return { ok: false, code: 'no_temple', message: 'Masteries are changed at a temple. Go inside one and open this menu there.' };
    const now = deps().now();
    const cd = waitAfter(state.swaps, now);
    if (!cd.ok) return { ok: false, code: 'cooldown', message: `You changed your masteries recently. Come back in ${formatWait(cd.waitMs)}.` };
    const check = skills.checkSwap([...state.skills.values()], change, openFlagsOf(state));
    if (!check.ok) return check;
    for (const code of check.release) await setMastered(state, code, false);
    if (check.master) await setMastered(state, check.master, true);
    if (deps().changeWaits) {
      await deps().db.query(
        'INSERT INTO character_mastery_swaps (character_id, released, mastered, temple_key) VALUES (?, ?, ?, ?)',
        [characterId, check.release.join(','), check.master, temple.key || null]
      );
      state.swaps.push(now);
    }
    const lost = await dropClassWithoutSkills(state);
    await audit(characterId, check.master || 'masteries', 'swap', null, `released ${check.release.join(',')}`);
    refresh(characterId);
    const gave = check.release.map(code => skills.getSkill(code).name).join(' and ');
    const next = waitAfter(state.swaps, now);
    return {
      ok: true,
      message: `You set aside ${gave}${check.master ? ` and take up ${skills.getSkill(check.master).name}` : ''}.${next.ok ? '' : ` Your next change is possible in ${formatWait(next.waitMs)}.`}${lost}`
    };
  });
}

/**
 * Adds EXP to a skill, creating its row on the first EXP. Magic before the
 * basics of spellcasting: ok false, code 'not_owned'.
 * @returns {Promise<{ok: boolean, code?: string, gained?: number, level?: number, tier?: string}>}
 */
/** "+3 XP" (one decimal under 10, so a soul bonus still shows). */
function formatExp(gained) {
  const n = Number(gained) || 0;
  const r = n < 10 ? Math.round(n * 10) / 10 : Math.round(n);
  return `+${r} XP`;
}

/** The chat line for a gain: "Picked Lavender: Alchemy +8 XP". */
function expLine(skill, gained, what) {
  const label = typeof what === 'string' && what.trim() ? `${what.trim()}: ` : '';
  return `${label}${skill.name} ${formatExp(gained)}`;
}

function awardExp(characterId, skillCode, amount, { source = 'activity', silent = false, what = null } = {}) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    const skill = skills.getSkill(skillCode);
    if (!skill) return { ok: false, code: 'not_owned' };
    // Only chosen skills earn EXP.
    const row = rowOf(state, skill.code);
    if (!row) return { ok: false, code: 'not_owned' };
    const openBefore = openGroups(state);
    const result = skills.addExp(row, amount, { bonusPct: skills.soulExpBonusPct(soulLevelOf(state)) + (bonusesOf(state, skill.code).exp || 0) });
    if (result.gained <= 0) return { ok: true, gained: 0, level: result.levelAfter, tier: result.tierAfter, capped: result.capped };
    await deps().db.query('UPDATE character_skills SET exp = ? WHERE character_id = ? AND skill_code = ?', [result.exp, characterId, skill.code]);
    row.exp = result.exp;
    // Every gain shows in chat: what was done, the skill, the EXP. Staff
    // grants answer for themselves.
    if (!silent && source !== 'staff') sayTo(characterId, expLine(skill, result.gained, what));
    if (result.levelAfter !== result.levelBefore) {
      if (!silent && result.levelAfter !== result.levelBefore) sayTo(characterId, levelUpMessage(skill, result, state));
      if (openGroups(state) > openBefore) sayTo(characterId, 'New classes are open to you: see Classes in the skills menu (K) and visit a temple.');
      refresh(characterId);
    }
    return { ok: true, gained: result.gained, level: result.levelAfter, tier: result.tierAfter, source };
  });
}

/** "One-Handed: you are now an Apprentice (level 20). <tier line> Choose your Apprentice perk in F3." */
function levelUpMessage(skill, result, state) {
  if (result.tierAfter === result.tierBefore) return `${skill.name} increased to ${result.levelAfter}.`;
  const idx = trees.reachedTier(result.levelAfter);
  const line = trees.linesOf(skill.code)[idx];
  const pick = trees.pickOptions(skill.code, idx).length > 0 && !trees.picksOf(skill.code, nodesBought(state, skill.code))[idx];
  return `${skill.name}: you are now ${articleFor(result.tierAfter)} ${result.tierAfter} (level ${result.levelAfter}).`
    + (line ? ` ${line}` : '')
    + (pick ? ` Choose your ${result.tierAfter} perk in the skills menu (K).` : '');
}

function articleFor(word) {
  return /^[AEIOU]/i.test(word) ? 'an' : 'a';
}

/** Throttled award for client-reported actions. */
function _throttledAward(characterId, skillCode, amount, source, what = null) {
  const key = `${characterId}:${skillCode}`;
  const now = deps().now();
  if (now - (_lastAward.get(key) || 0) < EXP_RULES.minGapMs) return Promise.resolve({ ok: false, code: 'throttled' });
  _lastAward.set(key, now);
  return awardExp(characterId, skillCode, amount, { source, what });
}

function awardSoulExp(characterId, amount, { source = 'soul' } = {}) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    if (!state.progression) return { ok: false, code: 'no_progression' };
    if (state.progression.soulLegendary) return { ok: true, gained: 0, level: skills.LEGENDARY_LEVEL };
    const before = soulLevelOf(state);
    const cap = skills.expForLevel(skills.MAX_EARNED_LEVEL);
    const next = Math.min(cap, state.progression.soulExp + Math.max(0, Math.floor(Number(amount) || 0)));
    state.progression.soulExp = next;
    await saveProgression(state);
    const after = soulLevelOf(state);
    if (after !== before) {
      const tier = skills.tierOf(after).name;
      sayTo(characterId, skills.tierOf(before).name !== tier
        ? `Your soul deepens. It is now ${articleFor(tier)} ${tier} soul (level ${after}).`
        : `Your soul grows stronger (level ${after}).`);
      refresh(characterId);
    }
    return { ok: true, level: after, source };
  });
}

/** Server-read perk bonuses of one skill (core/skill-tree-data.js BONUS keys). */
function bonusesOf(state, skillCode) {
  const row = rowOf(state, skillCode);
  return row ? trees.bonuses(skillCode, skills.levelOfRow(row), nodesBought(state, skillCode)) : {};
}

/** The gather.* bonuses are a chance of one more, and Luck adds to every one of them. */
async function perkBonus(characterId, skillCode, key) {
  const state = await loadState(characterId);
  return (bonusesOf(state, skillCode)[key] || 0) + (key.startsWith('gather.') ? luckOf(state) : 0);
}

/** Percent chance of one more from Luck. */
function luckOf(state) {
  const attributes = attributesOf(state);
  return attributes ? skills.luckBonusChance(attributes.luck) * 100 : 0;
}

async function luckBonus(characterId) {
  return luckOf(await loadState(characterId));
}

/** How many picks went into each specialization of a skill (for Callings). */
async function specializationOf(characterId, skillCode) {
  const state = await loadState(characterId);
  const row = rowOf(state, skillCode);
  return trees.specialization(skillCode, row ? skills.levelOfRow(row) : 0, nodesBought(state, skillCode));
}

/** The one perk of a reached tier, picked in F3. */
function pickNode(characterId, skillCode, nodeCode) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    const skill = skills.getSkill(skillCode);
    const row = skill ? state.skills.get(skill.code) : null;
    if (!row) return { ok: false, message: skill ? `Practise ${skill.name} first.` : 'Unknown skill.' };
    const check = trees.canPick({ skillCode: skill.code, nodeCode, level: skills.levelOfRow(row), stored: nodesBought(state, skill.code) });
    if (!check.ok) return check;
    await deps().db.query(
      'INSERT INTO character_skill_nodes (character_id, skill_code, node_code) VALUES (?, ?, ?)',
      [characterId, skill.code, check.node.code]
    );
    if (!state.nodes.has(skill.code)) state.nodes.set(skill.code, new Set());
    state.nodes.get(skill.code).add(check.node.code);
    await audit(characterId, skill.code, 'pick', null, check.node.code);
    refresh(characterId);
    return { ok: true, message: `${skill.name}: you chose ${check.node.name}.` };
  });
}

function spendAttributes(characterId, spend) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    if (!state.progression) return { ok: false, message: 'Choose your profession first (K).' };
    const p = state.progression;
    const staffAndSpent = {};
    for (const key of skills.ATTRIBUTES) staffAndSpent[key] = p.spent[key] + p.staff[key];
    const r = skills.spendAttributePoints({ base: p.base, added: staffAndSpent, available: attributePointsOf(state), spend });
    if (!r.ok) return r;
    const s = skills.normalizeAttributes(spend);
    for (const key of skills.ATTRIBUTES) p.spent[key] += s[key];
    await saveProgression(state);
    refresh(characterId);
    return { ok: true, message: `Spent ${r.used} attribute point(s).` };
  });
}

/** Enchanting: taught by a Master Enchanter or staff, then chosen like any other skill. */
function unlockEnchanting({ teacherCharacterId = null, studentCharacterId, isStaff = false }) {
  return _withLock(studentCharacterId, async () => {
    if (!isStaff) {
      if (teacherCharacterId === studentCharacterId) return { ok: false, message: 'You cannot teach yourself.' };
      const row = rowOf(await loadState(teacherCharacterId), skills.TAUGHT_SKILL);
      if (!row || skills.levelOfRow(row) < skills.MASTER_LEVEL) return { ok: false, message: 'Only a Master Enchanter can teach Enchanting.' };
    }
    const student = await loadState(studentCharacterId);
    if (!student.progression) return { ok: false, message: 'They have not chosen their path yet (K).' };
    if (student.progression.enchantingUnlocked) return { ok: false, message: 'They have already been taught Enchanting.' };
    await openEnchanting(student, teacherCharacterId, isStaff);
    refresh(studentCharacterId);
    sayTo(studentCharacterId, 'You have been taught Enchanting. You can now take it up as one of your skills (K).');
    return { ok: true, message: 'They can now take up Enchanting (K).' };
  });
}

async function openEnchanting(state, teacherCharacterId, isStaff) {
  await deps().db.query(
    'UPDATE character_progression SET enchanting_unlocked = 1, enchanting_unlocked_by = ? WHERE character_id = ?',
    [teacherCharacterId, state.characterId]
  );
  state.progression.enchantingUnlocked = true;
  await audit(state.characterId, skills.TAUGHT_SKILL, 'unlock', null, isStaff ? 'staff' : null, teacherCharacterId);
}

/** The basics of spellcasting: a magic Master or staff. */
function unlockMagic({ teacherCharacterId = null, studentCharacterId, isStaff = false }) {
  return _withLock(studentCharacterId, async () => {
    if (!isStaff) {
      const teacher = await loadState(teacherCharacterId);
      const isMagicMaster = [...teacher.skills.values()].some(r => {
        const s = skills.getSkill(r.skill_code);
        return s && s.category === 'magic' && skills.levelOfRow(r) >= skills.MASTER_LEVEL;
      });
      if (!isMagicMaster) return { ok: false, message: 'Only a Master of a school of magic can teach spellcasting.' };
      if (teacherCharacterId === studentCharacterId) return { ok: false, message: 'You cannot teach yourself.' };
    }
    const student = await loadState(studentCharacterId);
    if (!student.progression) return { ok: false, message: 'They have not chosen their path yet (K).' };
    if (student.progression.magicUnlocked) return { ok: false, message: 'They already know the basics of spellcasting.' };
    student.progression.magicUnlocked = true;
    await deps().db.query(
      'UPDATE character_progression SET magic_unlocked = 1, magic_unlocked_by = ? WHERE character_id = ?',
      [teacherCharacterId, studentCharacterId]
    );
    await audit(studentCharacterId, 'magic', 'unlock', null, isStaff ? 'staff' : null, teacherCharacterId);
    await applyMagic(student);
    refresh(studentCharacterId);
    sayTo(studentCharacterId, 'You understand the basics of spellcasting. The schools of magic are open to you (K).');
    return { ok: true, message: 'They can now practise every school of magic (K).' };
  });
}

// ─── Staff ────────────────────────────────────────────────────────────────

function staffSetLevel(characterId, skillCode, level, byCharacterId) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    const l = Math.floor(Number(level));
    if (!Number.isInteger(l) || l < 1 || l > skills.MAX_EARNED_LEVEL) {
      return { ok: false, message: `Level must be 1-${skills.MAX_EARNED_LEVEL}. Use /legendary for 100.` };
    }
    if (skillCode === skills.SOUL_CODE) {
      if (!state.progression) return { ok: false, message: 'They have not chosen their path yet (K).' };
      state.progression.soulExp = skills.expForLevel(l);
      state.progression.soulLegendary = false;
      await saveProgression(state);
    } else {
      if (!skills.getSkill(skillCode)) return { ok: false, message: 'Unknown skill.' };
      if (!state.skills.has(skillCode)) await insertSkill(state, skillCode, 'secondary');
      const row = state.skills.get(skillCode);
      if (row.extra && l > skills.capOfRow(row)) {
        return { ok: false, message: `Their Shamanism stops at ${skills.capOfRow(row)} (Skaal Village rank).` };
      }
      if (!row.extra && l > skills.capForSlot(row.slot)) {
        return { ok: false, message: `They do not master it, so it stops at ${skills.ADEPT_CAP}. Master it first: /skillgrant <player#> <skill> master` };
      }
      row.exp = skills.expForLevel(l);
      row.legendary = false;
      await deps().db.query('UPDATE character_skills SET exp = ?, legendary = 0 WHERE character_id = ? AND skill_code = ?', [row.exp, characterId, skillCode]);
    }
    await dropClassWithoutSkills(state);
    await audit(characterId, skillCode, 'set_level', l, null, byCharacterId);
    refresh(characterId);
    return { ok: true, message: `Set to level ${l} (${skills.tierOf(l).name}).` };
  });
}

function staffSetLegendary(characterId, skillCode, on, bonus, byCharacterId) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    const text = bonus ? String(bonus).slice(0, 200) : null;
    if (skillCode === skills.SOUL_CODE) {
      if (!state.progression) return { ok: false, message: 'They have not chosen their path yet (K).' };
      state.progression.soulLegendary = Boolean(on);
      if (!on) state.progression.soulExp = Math.min(state.progression.soulExp, skills.expForLevel(skills.MAX_EARNED_LEVEL));
      await saveProgression(state);
    } else {
      if (!skills.getSkill(skillCode)) return { ok: false, message: 'Unknown skill.' };
      if (!state.skills.has(skillCode)) await insertSkill(state, skillCode, 'secondary');
      const row = state.skills.get(skillCode);
      row.legendary = Boolean(on);
      row.legendaryBonus = on ? text : null;
      if (!on) row.exp = Math.min(row.exp, skills.expForLevel(skills.capOfRow({ ...row, legendary: false })));
      await deps().db.query(
        'UPDATE character_skills SET legendary = ?, legendary_bonus = ?, exp = ? WHERE character_id = ? AND skill_code = ?',
        [on ? 1 : 0, row.legendaryBonus, row.exp, characterId, skillCode]
      );
    }
    await audit(characterId, skillCode, on ? 'legendary' : 'legendary_off', null, text, byCharacterId);
    refresh(characterId);
    if (on) {
      const name = skillCode === skills.SOUL_CODE ? 'soul' : skills.getSkill(skillCode).name;
      sayTo(characterId, `Your ${name} is now Legendary.${text ? ` Bonus: ${text}` : ''}`);
    }
    return { ok: true, message: on ? 'Set to Legendary (100).' : 'Legendary removed.' };
  });
}

/**
 * Staff: every skill to 99 at once. Every skill but the magic schools becomes
 * a mastery (past the usual limit), magic is unlocked, and the soul goes to
 * 99 too. Legendary skills stay at 100. Shamanism follows the Skaal rank and
 * is left alone.
 */
async function staffMaxAll(characterId, byCharacterId) {
  const first = await loadState(characterId);
  if (!first.progression) return { ok: false, message: 'They have not chosen their path yet (K).' };
  if (!first.progression.magicUnlocked) {
    const u = await unlockMagic({ teacherCharacterId: byCharacterId, studentCharacterId: characterId, isStaff: true });
    if (!u.ok) return u;
  }
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    const top = skills.MAX_EARNED_LEVEL;
    const exp = skills.expForLevel(top);
    const mastered = masteredOf(state);
    if (!openFlagsOf(state).enchantingUnlocked) await openEnchanting(state, byCharacterId, true);
    let count = 0;
    for (const skill of skills.SKILLS) {
      if (skill.restricted) continue;
      if (!skills.isMagicSchool(skill.code) && !mastered.includes(skill.code)) await setMastered(state, skill.code, true);
      if (!state.skills.has(skill.code)) await insertSkill(state, skill.code, 'secondary');
      const row = state.skills.get(skill.code);
      if (row.legendary) continue;
      if (row.exp < exp) {
        row.exp = exp;
        await deps().db.query('UPDATE character_skills SET exp = ? WHERE character_id = ? AND skill_code = ?', [exp, characterId, skill.code]);
      }
      count++;
    }
    if (!state.progression.soulLegendary && state.progression.soulExp < exp) {
      state.progression.soulExp = exp;
      await saveProgression(state);
    }
    await audit(characterId, 'all', 'max_all', top, null, byCharacterId);
    refresh(characterId);
    sayTo(characterId, `Staff raised every skill to ${top}.`);
    return { ok: true, message: `Every skill (${count}) and the soul are now ${top}. Magic is unlocked.` };
  });
}

/**
 * Staff: master a skill (also past the limit of three) or set a mastery
 * aside, with no temple and no cooldown. Magic stays closed unless unlocked.
 * @param {'master'|'release'} mode
 */
function staffGrantSkill(characterId, skillCode, mode, byCharacterId) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    if (!state.progression) return { ok: false, message: 'They have not chosen their path yet (K).' };
    const skill = skills.getSkill(skillCode);
    if (!skill) return { ok: false, message: 'Unknown skill.' };
    if (skill.restricted) return { ok: false, message: 'Shamanism follows the Skaal Village rank; use /skaalgrant for spells.' };
    if (skills.isMagicSchool(skill.code)) return { ok: false, message: 'Magic is not a mastery. Use /teachmagic or /schoolgive.' };
    const on = mode !== 'release';
    const mastered = masteredOf(state).includes(skill.code);
    if (on === mastered) return { ok: false, message: on ? `They already master ${skill.name}.` : `They do not master ${skill.name}.` };
    if (on && skill.code === skills.TAUGHT_SKILL && !openFlagsOf(state).enchantingUnlocked) await openEnchanting(state, byCharacterId, true);
    await setMastered(state, skill.code, on);
    await dropClassWithoutSkills(state);
    await audit(characterId, skill.code, on ? 'grant_mastery' : 'release_mastery', null, null, byCharacterId);
    refresh(characterId);
    return { ok: true, message: on ? `They now master ${skill.name} (${masteredOf(state).length} masteries).` : `${skill.name} is no longer one of their masteries.` };
  });
}

function staffRemoveSkill(characterId, skillCode, byCharacterId) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    if (!state.skills.has(skillCode)) return { ok: false, message: 'They do not know that skill.' };
    const { db } = deps();
    await db.query('DELETE FROM character_skill_nodes WHERE character_id = ? AND skill_code = ?', [characterId, skillCode]);
    await db.query('DELETE FROM character_skills WHERE character_id = ? AND skill_code = ?', [characterId, skillCode]);
    state.skills.delete(skillCode);
    state.nodes.delete(skillCode);
    await dropClassWithoutSkills(state);
    await audit(characterId, skillCode, 'remove', null, null, byCharacterId);
    refresh(characterId);
    return { ok: true, message: `Removed ${skills.getSkill(skillCode).name}.` };
  });
}

/** Sets an attribute's total by adjusting the staff part (not the player's points). */
function staffSetAttribute(characterId, attribute, value, byCharacterId) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    if (!state.progression) return { ok: false, message: 'They have not chosen their path yet (K).' };
    const key = String(attribute || '').toLowerCase();
    if (!skills.ATTRIBUTES.includes(key)) return { ok: false, message: `Attribute must be one of: ${skills.ATTRIBUTES.join(', ')}.` };
    const v = Math.floor(Number(value));
    if (!Number.isInteger(v) || v < 0 || v > skills.ATTRIBUTE_CAP) return { ok: false, message: 'Value must be 0-100.' };
    const p = state.progression;
    p.staff[key] = v - p.base[key] - p.spent[key];
    await saveProgression(state);
    await audit(characterId, 'attributes', 'set', v, key, byCharacterId);
    refresh(characterId);
    return { ok: true, message: `${skills.ATTRIBUTE_NAMES[key]} set to ${v}.` };
  });
}

/** Wipes skills, nodes, attributes and soul level so the player can choose again. */
function staffReset(characterId, byCharacterId) {
  return _withLock(characterId, async () => {
    const { db } = deps();
    await db.query('DELETE FROM character_skill_nodes WHERE character_id = ?', [characterId]);
    await db.query('DELETE FROM character_skills WHERE character_id = ?', [characterId]);
    await db.query('DELETE FROM character_progression WHERE character_id = ?', [characterId]);
    await db.query('DELETE FROM character_mastery_swaps WHERE character_id = ?', [characterId]);
    const state = await loadState(characterId);
    state.progression = null;
    state.skills.clear();
    state.nodes.clear();
    state.swaps = [];
    await audit(characterId, 'all', 'reset', null, null, byCharacterId);
    refresh(characterId);
    sayTo(characterId, 'Your skills were reset by staff. Press K to choose again.');
    return { ok: true, message: 'Reset. They can choose again with K.' };
  });
}

// ─── Mirrored mod forms (Mundus, Pilgrim, …) ─────────────────────────────

function storeModReport(characterId, report) {
  return _withLock(characterId, async () => {
    const state = await loadState(characterId);
    const diff = progressionForms.diffReport(_catalog.tracked, state.modForms, report || {});
    const { db } = deps();
    for (const f of diff.add) {
      await db.query('INSERT IGNORE INTO character_mod_forms (character_id, form_kind, form_desc) VALUES (?, ?, ?)', [characterId, f.kind, f.formDesc]);
      state.modForms.add(`${f.kind}|${f.formDesc}`);
    }
    for (const f of diff.remove) {
      await db.query('DELETE FROM character_mod_forms WHERE character_id = ? AND form_kind = ? AND form_desc = ?', [characterId, f.kind, f.formDesc]);
      state.modForms.delete(`${f.kind}|${f.formDesc}`);
    }
    if (diff.add.length || diff.remove.length) {
      deps().logger.log(`[skills] character ${characterId}: mod progression +${diff.add.length} -${diff.remove.length}`);
    }
    return diff;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Inbound: client reports, gameplay activity, soul events
// ─────────────────────────────────────────────────────────────────────────────

/**
 * EXP for one landed hit: 2 on a training dummy, otherwise by the target's
 * level, 4 for levels 1-5 and 2 more for every 5 levels after that (6-10: 6,
 * 11-15: 8, 16-20: 10…). A power attack gives three times as much. A client
 * too old to send the level gets the flat rate.
 */
function hitExp(report) {
  let base;
  const level = Math.floor(Number(report && report.level));
  if (report && report.dummy) base = EXP_RULES.dummyHit;
  else if (!Number.isFinite(level) || level < 1) base = EXP_RULES.hit;
  else base = 2 + 2 * Math.ceil(Math.min(level, EXP_RULES.maxHitLevel) / 5);
  return report && report.power ? base * EXP_RULES.powerHitFactor : base;
}

function isDowned(characterId) {
  try {
    const cs = require('./core/character-state');
    return cs.get(characterId) === cs.STATES.DOWNED;
  } catch {
    return false;
  }
}

async function handleReport(actorId, report) {
  if (!report || typeof report !== 'object') return;
  const data = characterOf(actorId);
  if (!data) return;
  const characterId = data.characterId;
  // Nothing is learned from a fight while lying downed.
  if ((report.kind === 'hit' || report.kind === 'block' || report.kind === 'struck') && isDowned(characterId)) return;
  switch (report.kind) {
    case 'mods':
      // Only after this session's progression was applied (sentAt present),
      // otherwise a fresh client would report "nothing" and wipe the record.
      if (!_synced.has(actorId) || !report.sentAt) return;
      await storeModReport(characterId, {
        perks: Array.isArray(report.perks) ? report.perks.slice(0, 2000) : [],
        spells: Array.isArray(report.spells) ? report.spells.slice(0, 2000) : [],
        unresolved: Array.isArray(report.unresolved) ? report.unresolved.slice(0, 2000) : []
      });
      return;
    case 'hit': {
      const amount = hitExp(report);
      const skill = skillForWeaponType(report.weaponType);
      if (skill) await _throttledAward(characterId, skill, amount, 'combat', 'Landed a hit');
      if (report.dual) await _throttledAward(characterId, 'dual_wielding', amount, 'combat', 'Landed a hit');
      if (report.sneak) await _throttledAward(characterId, 'stealth', EXP_RULES.sneakAttack, 'stealth', 'Sneak attack');
      return;
    }
    case 'block':
      await _throttledAward(characterId, 'block', EXP_RULES.block, 'combat', 'Blocked a hit');
      return;
    case 'sneak':
      await _throttledAward(characterId, 'stealth', EXP_RULES.sneak, 'stealth', 'Sneaking');
      return;
    case 'lockpick':
    case 'pickpocket':
      await _throttledAward(characterId, 'stealth', EXP_RULES[report.kind], 'stealth', report.kind === 'lockpick' ? 'Picked a lock' : 'Picked a pocket');
      return;
    case 'potion':
      await _throttledAward(characterId, 'alchemist', EXP_RULES.potion, 'alchemy', 'Made a potion');
      return;
    case 'enchant':
      await _throttledAward(characterId, 'enchanter', EXP_RULES.enchant, 'enchanting', 'Enchanted an item');
      return;
    case 'run':
      await _throttledAward(characterId, 'athletics', EXP_RULES.run, 'movement', 'Sprinting');
      return;
    case 'jump':
      await _throttledAward(characterId, 'acrobatics', EXP_RULES.jump, 'movement', 'Jumping');
      return;
    case 'struck': {
      const skill = skillForWeightClass(report.weightClass);
      if (skill) await _throttledAward(characterId, skill, EXP_RULES.struck, 'combat', 'Took a hit');
      return;
    }
    case 'cast': {
      const spellName = report.spell != null ? formNames.nameOf(Number(report.spell) >>> 0) : null;
      const cast = spellName ? `Cast ${spellName}` : 'Cast a spell';
      if (report.spell != null && deps().isShamanSpell(Number(report.spell) >>> 0)) {
        await _throttledAward(characterId, SHAMANISM, EXP_RULES.cast, 'magic', cast);
        return;
      }
      if (report.spell != null && typeof deps().isNatureSpell === 'function' && deps().isNatureSpell(Number(report.spell) >>> 0)) {
        await _throttledAward(characterId, 'nature', EXP_RULES.cast, 'magic', cast);
        return;
      }
      const skill = skills.getSkill(String(report.school || '').toLowerCase());
      if (skill && skill.category === 'magic') await _throttledAward(characterId, skill.code, EXP_RULES.cast, 'magic', cast);
      return;
    }
    default:
  }
}

/** recipe form id → skill code (or null), read once per recipe. */
const _recipeSkill = new Map();

function recipeSkill(recipeId) {
  const id = Number(recipeId) >>> 0;
  if (_recipeSkill.has(id)) return _recipeSkill.get(id);
  const api = deps().mp();
  let recipe = null;
  if (api && typeof api.lookupEspmRecordById === 'function') {
    try { recipe = craftSkills.readRecipe(id, (x) => api.lookupEspmRecordById(x)); } catch (_) { recipe = null; }
  }
  const skill = craftSkills.skillForRecipe(recipe);
  if (!skill) {
    deps().logger.log(`[skills] craft recipe ${id.toString(16)} (${(recipe && recipe.editorId) || '?'}, bench ${(recipe && recipe.benchEditorId) || '?'}) trains no skill.`);
  }
  _recipeSkill.set(id, skill);
  return skill;
}

/**
 * mp.onCraft: every workbench craft the server accepted. A recipe staff made
 * (item-recipes-service.js) comes with its own {skill, benchEditorId, inputs}.
 */
function handleCraft(actorId, itemBaseId, count, recipeId, staffRecipe = null) {
  const data = characterOf(actorId);
  if (!data) return;
  const skill = staffRecipe ? staffRecipe.skill : itemRules.makeSkill(itemBaseId) || recipeSkill(recipeId);
  if (!skill) return;
  const name = formNames.nameOf(itemBaseId);
  const n = Math.max(1, Number(count) || 1);
  const what = name ? `Crafted ${n > 1 ? n + ' ' : ''}${name}` : 'Crafted an item';
  skillActivity.report({ characterId: data.characterId, skill, amount: craftSkills.CRAFT_EXP, source: 'craft', what });
  // After the server has taken the materials and handed over the item.
  setImmediate(() => craftPerks(actorId, data.characterId, skill, itemBaseId, recipeId, staffRecipe).catch(err => deps().logger.error('[skills] craft perks failed:', err.message)));
}

function craftClassOf(skill, itemBaseId, recipe) {
  const espm = require('./core/espm');
  const { type, editorId } = espm.lookup(itemBaseId);
  const data = (t) => { const f = (espm.fieldsOf(itemBaseId) || []).find(x => x && x.type === t); return f && f.data ? f.data : null; };
  let armorType;
  if (type === 'ARMO') { const b = data('BOD2') || data('BODT'); armorType = b ? b[b.length >= 12 ? 8 : 4] : undefined; }
  const anim = type === 'WEAP' ? (data('DNAM') || [])[0] : undefined;
  return craftSkills.craftClass({ skill, benchEditorId: recipe.benchEditorId, type, label: `${formNames.nameOf(itemBaseId) || ''} ${editorId || ''}`, anim, armorType });
}

/** The save.* and extra.* perks of the crafter: one more of the item, or the materials back. */
async function craftPerks(actorId, characterId, skill, itemBaseId, recipeId, staffRecipe = null) {
  const d = deps();
  const bonus = bonusesOf(await loadState(characterId), skill);
  if (!Object.keys(bonus).some(k => /^(save|extra)\./.test(k))) return null;
  const recipe = staffRecipe || craftSkills.readRecipe(Number(recipeId) >>> 0, id => d.mp().lookupEspmRecordById(id));
  const made = recipe && craftClassOf(skill, itemBaseId, recipe);
  if (!made) return null;
  const roll = pct => pct > 0 && d.random() * 100 < pct;
  const give = (baseId, count, reason) => d.giveItem({
    actorId, characterId, baseId, count, reason, module: 'skills', idempotencyKey: `skills_${reason}_${characterId}_${baseId.toString(16)}_${d.now()}`
  });
  const out = { extra: false, saved: false };
  if (roll(bonus[`extra.${made}`]) && await give(itemBaseId >>> 0, 1, 'craft_extra')) {
    out.extra = true;
    sayTo(characterId, `Your skill yields one more: ${formNames.nameOf(itemBaseId) || 'item'}.`);
  }
  if (recipe.inputs.length && roll(bonus[`save.${made}`])) {
    for (const i of recipe.inputs) if (await give(i.baseId, i.count, 'craft_save')) out.saved = true;
    if (out.saved) sayTo(characterId, 'You worked cleanly and kept your materials.');
  }
  return out;
}

function handleActivity(activity) {
  const characterId = Number(activity.characterId);
  const skillCode = activity.skill || PROFESSION_TO_SKILL[activity.professionCode];
  if (!skillCode || !skills.getSkill(skillCode)) return null;
  const amount = Number(activity.amount);
  if (!(amount > 0)) return null;
  return awardExp(characterId, skillCode, amount, { source: activity.source || 'activity', what: activity.what || null });
}

const _soulHandlers = [];

function subscribeSoul() {
  let soulService;
  try { soulService = require('./soul-service'); } catch { return; }
  if (typeof soulService.onSoulEvent !== 'function') return;
  for (const [event, amount] of Object.entries(SOUL_EXP)) {
    const handler = (payload) => {
      if (!payload || !Number.isInteger(payload.characterId)) return;
      awardSoulExp(payload.characterId, amount, { source: event }).catch(err =>
        deps().logger.error('[skills] soul EXP failed:', err.message));
    };
    soulService.onSoulEvent(event, handler);
    _soulHandlers.push([soulService, event, handler]);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Gameplay gates (for mining, harvesting, crafting code)
// ─────────────────────────────────────────────────────────────────────────────

/** Effective level (with attribute modifier) of an owned skill, 0 if not owned. */
async function skillLevel(characterId, skillCode) {
  const state = await loadState(characterId);
  const row = rowOf(state, skillCode);
  if (!row) return 0;
  const attributes = attributesOf(state);
  return attributes ? skills.effectiveLevel(skillCode, row, attributes) : skills.levelOfRow(row);
}

/** Does the character have this node (a line reached, or the tier's pick)? */
async function hasUnlock(characterId, skillCode, nodeCode) {
  const state = await loadState(characterId);
  const row = rowOf(state, skillCode);
  if (!row) return false;
  return trees.ownedNodes(skillCode, skills.levelOfRow(row), nodesBought(state, skillCode)).includes(nodeCode);
}

/**
 * Has the character mastered this skill? Read from the loaded state only, for
 * hooks that must answer at once: null while the state is not loaded yet
 * (it starts loading).
 */
function hasMasteredNow(characterId, skillCode) {
  const state = _states.get(characterId);
  if (!state) {
    loadState(characterId).catch(() => {});
    return null;
  }
  return masteredOf(state).includes(skillCode);
}

async function canMine(characterId, ore) {
  return skills.canMine(ore, await skillLevel(characterId, 'prospector'));
}

async function canHarvestCreature(characterId, creature) {
  return skills.canHarvestCreature(creature, await skillLevel(characterId, 'hunter'));
}

// ─────────────────────────────────────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────────────────────────────────────

function formatSkillLine(s) {
  const mod = s.modifier ? ` (${s.modifier > 0 ? '+' : ''}${s.modifier} ${skills.ATTRIBUTE_NAMES[s.attribute]})` : '';
  const exp = s.legendary ? 'Legendary' : (s.needed ? `${s.into}/${s.needed} EXP` : (s.mastered ? 'highest level' : `stops at Adept ${s.cap}`));
  const mastered = s.mastered ? ', mastered' : '';
  const picks = s.pendingPicks ? ` · ${s.pendingPicks} perk(s) to choose` : '';
  return `${s.name}${mastered} — ${s.tier} ${s.level}${mod} · ${exp}${picks}`;
}

/** Mastered and practised skills only; the rest are Novice 1. */
function profileLines(profile) {
  if (!profile.chosen) return ['You have not chosen your path yet. Press K.'];
  const m = profile.masteries;
  const lines = [`Character level ${profile.characterLevel} · ${profile.attributePoints} attribute point(s) to spend · Soul: ${profile.soul.tier} ${profile.soul.level} · Skills ${m.skills.length}/${m.max}`];
  for (const s of profile.skills) if (s.mastered || s.practised) lines.push(formatSkillLine(s));
  if (!profile.magicUnlocked) lines.push('Magic: not yet learned.');
  return lines;
}

function isStaffWith(actorId) {
  const { admin } = deps();
  return Boolean(admin && typeof admin.hasPermission === 'function' && admin.hasPermission(actorId, PERMISSION));
}

function parseTarget(args) {
  const parts = String(args || '').trim().split(/\s+/).filter(Boolean);
  const actorId = Number(parts[0]);
  return { actorId: Number.isFinite(actorId) ? actorId : null, rest: parts.slice(1) };
}

/** Skill or soul code from a typed name. */
function skillOrSoul(text) {
  if (String(text || '').toLowerCase() === skills.SOUL_CODE) return skills.SOUL_CODE;
  const s = skills.findSkill(text);
  return s ? s.code : null;
}

async function cmdSkills(actorId) {
  const data = characterOf(actorId);
  if (!data) return say(actorId, 'No active character.');
  const state = await loadState(data.characterId);
  for (const line of profileLines(buildProfile(state))) say(actorId, line);
}

async function cmdAttributes(actorId) {
  const data = characterOf(actorId);
  if (!data) return say(actorId, 'No active character.');
  const profile = buildProfile(await loadState(data.characterId));
  if (!profile.chosen) return say(actorId, 'You have not chosen your path yet. Press K.');
  say(actorId, profile.attributes.map(a => `${a.name} ${a.value}${a.modifier ? ` (${a.modifier > 0 ? '+' : ''}${a.modifier})` : ''}`).join(' · '));
  say(actorId, `${profile.attributePoints} point(s) to spend — use the skills menu (K).`);
}

function cmdMenu(actorId) {
  const data = characterOf(actorId);
  if (!data) return say(actorId, 'No active character.');
  return openPanel(actorId);
}

const cmdTeachMagic = (actorId, args) => teachCommand(actorId, args, '/teachmagic', unlockMagic);
const cmdTeachEnchanting = (actorId, args) => teachCommand(actorId, args, '/teachenchanting', unlockEnchanting);

async function teachCommand(actorId, args, name, unlock) {
  const teacher = characterOf(actorId);
  if (!teacher) return say(actorId, 'No active character.');
  const { actorId: targetActor } = parseTarget(args);
  const student = targetActor ? characterOf(targetActor) : null;
  if (!student) return say(actorId, `Usage: ${name} <player#>`);
  const r = await unlock({ teacherCharacterId: teacher.characterId, studentCharacterId: student.characterId, isStaff: isStaffWith(actorId) });
  say(actorId, r.message);
}

// ─── Spells for staff, testers and events ─────────────────────────────────

let _spellIndex = null;

function spellIndex() {
  if (!_spellIndex) {
    _spellIndex = require('./core/plugin-record-index').createRecordIndex({ types: ['SPEL', 'MGEF', 'BOOK'], spells: true, label: 'spell' });
  }
  return _spellIndex;
}

function defaultSpellDeps() {
  const api = () => (typeof mp !== 'undefined' ? mp : null);
  const papyrus = (fn, actorId, spellId) => {
    const m = api();
    if (!m) throw new Error('no server api');
    m.callPapyrusFunction('method', 'Actor', fn, { type: 'form', desc: m.getDescFromId(actorId) }, fn === 'AddSpell'
      ? [{ type: 'espm', desc: m.getDescFromId(spellId) }, false]
      : [{ type: 'espm', desc: m.getDescFromId(spellId) }]);
  };
  return {
    search: async (query) => {
      return spellIndex().search({ query, types: ['SPEL'], limit: 50 });
    },
    /** Every spell a tome teaches, with its school and minimum skill (null while the index is unavailable). */
    learnable: async () => {
      const all = await spellIndex().all();
      return all ? all.filter(sp => sp.school) : null;
    },
    idOfDesc: (desc) => {
      const m = api();
      const id = m && typeof m.getIdFromDesc === 'function' ? m.getIdFromDesc(desc) : 0;
      return Number.isInteger(id) && id > 0 ? id >>> 0 : null;
    },
    add: (actorId, spellId) => papyrus('AddSpell', actorId, spellId),
    remove: (actorId, spellId) => papyrus('RemoveSpell', actorId, spellId)
  };
}

function spellLabel(sp) {
  return `${sp.name} (0x${sp.baseId.toString(16).padStart(8, '0')}${sp.plugin ? `, ${sp.plugin}` : ''})`;
}

/**
 * One spell from a name or a FormID. A name that fits several spells lists
 * them instead, unless exactly one is named that exactly.
 * @returns {Promise<{spell?: {baseId:number, name:string, plugin:string|null}, message?: string}>}
 */
async function findSpell(query) {
  const q = String(query || '').trim();
  if (!q) return { message: 'Name a spell, or give its FormID (0x...).' };
  const hex = /^(?:0x)?([0-9a-f]{1,8})$/i.exec(q);
  let found = null;
  try { found = await deps().spells.search(q); } catch { found = null; }
  if (!found) {
    if (hex && (/^0x/i.test(q) || /[a-f]/i.test(hex[1]))) return { spell: { baseId: parseInt(hex[1], 16) >>> 0, name: q, plugin: null } };
    return { message: 'Spell search is not ready on this server. Use the FormID (0x...).' };
  }
  if (found.length === 0) return { message: `No spell matches "${q}". Try /spellfind.` };
  const exact = found.filter(sp => sp.name.toLowerCase() === q.toLowerCase());
  if (found.length === 1 || exact.length === 1) return { spell: exact.length === 1 ? exact[0] : found[0] };
  const list = (exact.length ? exact : found).slice(0, 6).map(spellLabel).join('; ');
  return { message: `Several spells match "${q}": ${list}${found.length > 6 && !exact.length ? '; …' : ''}. Use the FormID.` };
}

/** Gives (or takes) the spells and says what happened. */
function changeSpells(targetActorId, list, give) {
  const done = [];
  for (const sp of list) {
    try {
      (give ? deps().spells.add : deps().spells.remove)(targetActorId, sp.baseId);
      done.push(sp.name);
    } catch (err) {
      deps().logger.error(`[skills] ${give ? 'AddSpell' : 'RemoveSpell'} 0x${sp.baseId.toString(16)} failed:`, err.message);
    }
  }
  syncKnownSpells(targetActorId, true);
  return done;
}

/** Nature's Druid spells from Novice up to the tier this level reaches. */
function natureSpellsUpTo(level) {
  const nature = require('./core/nature-magic');
  const reached = trees.reachedTier(level);
  const tiers = skills.TIERS.slice(0, reached + 1).map(t => t.key);
  return nature.SPELLS.filter(sp => tiers.includes(sp.tier))
    .map(sp => ({ baseId: deps().spells.idOfDesc(sp.desc), name: sp.name, plugin: nature.PLUGIN }))
    .filter(sp => sp.baseId);
}

/** Vanilla minimum skill (0/25/50/75/100) to tier index (Novice 0 .. Master 4). */
function tierOfMinSkill(minSkill) {
  const m = Number(minSkill) || 0;
  return m >= 100 ? 4 : m >= 75 ? 3 : m >= 50 ? 2 : m >= 25 ? 1 : 0;
}

const SPELL_SCHOOLS = Object.freeze(['alteration', 'conjuration', 'destruction', 'illusion', 'restoration', 'nature', 'shamanism']);

/**
 * Every learnable spell of a school up to a tier. Nature is its 15 Druid
 * spells; the vanilla schools leave out Nature's and the Skaal's spells.
 */
async function schoolSpells(schoolCode, topTier) {
  if (schoolCode === 'nature') {
    const nature = require('./core/nature-magic');
    return nature.SPELLS.filter(sp => skills.TIERS.findIndex(t => t.key === sp.tier) <= topTier)
      .map(sp => ({ baseId: deps().spells.idOfDesc(sp.desc), name: sp.name, plugin: nature.PLUGIN }))
      .filter(sp => sp.baseId);
  }
  const all = await deps().spells.learnable();
  if (!all) return null;
  const school = skills.getSkill(schoolCode).name;
  return all.filter(sp => sp.school === school && tierOfMinSkill(sp.minSkill) <= topTier
    && !deps().isNatureSpell(sp.baseId) && !deps().isShamanSpell(sp.baseId));
}

async function cmdSpellFind(actorId, args) {
  if (!isStaffWith(actorId)) return say(actorId, 'Staff only.');
  const q = String(args || '').trim();
  if (!q) return say(actorId, 'Usage: /spellfind <words>');
  let found = null;
  try { found = await deps().spells.search(q); } catch { found = null; }
  if (!found) return say(actorId, 'Spell search is not ready on this server. Use the FormID (0x...).');
  if (found.length === 0) return say(actorId, `No spell matches "${q}".`);
  say(actorId, `${found.length >= 50 ? '50+' : found.length} spell(s): ${found.slice(0, 10).map(spellLabel).join('; ')}${found.length > 10 ? '; …' : ''}`);
}

/** Wraps a staff command: permission, target, and the staff character id. */
function staffCommand(usage, fn) {
  return async (actorId, args) => {
    if (!isStaffWith(actorId)) return say(actorId, 'Staff only.');
    const { actorId: targetActor, rest } = parseTarget(args);
    const target = targetActor ? characterOf(targetActor) : null;
    if (!target) return say(actorId, `Usage: ${usage}`);
    const me = characterOf(actorId);
    const result = await fn({ actorId, target, targetActorId: targetActor, rest, byCharacterId: me ? me.characterId : null });
    if (result && result.message) say(actorId, result.message);
  };
}

const cmdSkillExp = staffCommand('/skillexp <player#> <skill|soul> <amount>', async ({ target, rest, byCharacterId }) => {
  const amount = Math.floor(Number(rest[rest.length - 1]));
  const code = skillOrSoul(rest.slice(0, -1).join(' '));
  if (!code || !Number.isInteger(amount) || amount <= 0) return { message: 'Usage: /skillexp <player#> <skill|soul> <amount>' };
  const r = code === skills.SOUL_CODE
    ? await awardSoulExp(target.characterId, amount, { source: 'staff' })
    : await awardExp(target.characterId, code, amount, { source: 'staff' });
  if (!r.ok) return { message: r.code === 'not_owned' ? 'They do not know that skill.' : 'They have not chosen their path yet (K).' };
  await audit(target.characterId, code, 'grant_exp', amount, null, byCharacterId);
  return { message: `Gave ${amount} EXP. Now level ${r.level}.` };
});

const cmdSkillSet = staffCommand('/skillset <player#> <skill|soul> <level 1-99>', async ({ target, rest, byCharacterId }) => {
  const code = skillOrSoul(rest.slice(0, -1).join(' '));
  if (!code) return { message: 'Usage: /skillset <player#> <skill|soul> <level 1-99>' };
  return staffSetLevel(target.characterId, code, rest[rest.length - 1], byCharacterId);
});

const cmdLegendary = staffCommand('/legendary <player#> <skill|soul> [bonus | off]', async ({ target, rest, byCharacterId }) => {
  // The skill name can be several words; the bonus text follows it.
  let code = null;
  let used = 0;
  for (let n = Math.min(3, rest.length); n >= 1; n--) {
    code = skillOrSoul(rest.slice(0, n).join(' '));
    if (code) { used = n; break; }
  }
  if (!code) return { message: 'Usage: /legendary <player#> <skill|soul> [bonus | off]' };
  const tail = rest.slice(used).join(' ').trim();
  if (tail.toLowerCase() === 'off') return staffSetLegendary(target.characterId, code, false, null, byCharacterId);
  return staffSetLegendary(target.characterId, code, true, tail || null, byCharacterId);
});

/** With no player#, the staff member's own character. */
async function cmdMaxSkills(actorId, args) {
  if (!isStaffWith(actorId)) return say(actorId, 'Staff only.');
  const text = String(args || '').trim();
  const targetActor = text ? parseTarget(text).actorId : actorId;
  const target = targetActor ? characterOf(targetActor) : null;
  if (!target) return say(actorId, 'Usage: /maxskills [player#]');
  const me = characterOf(actorId);
  const r = await staffMaxAll(target.characterId, me ? me.characterId : null);
  say(actorId, r.message);
}

const cmdSkillGrant = staffCommand('/skillgrant <player#> <skill> <master|release>', async ({ target, rest, byCharacterId }) => {
  const mode = String(rest[rest.length - 1] || '').toLowerCase();
  const skill = skills.findSkill(rest.slice(0, -1).join(' '));
  if (!skill || (mode !== 'master' && mode !== 'release')) return { message: 'Usage: /skillgrant <player#> <skill> <master|release>' };
  return staffGrantSkill(target.characterId, skill.code, mode, byCharacterId);
});

const cmdSkillRemove = staffCommand('/skillremove <player#> <skill>', async ({ target, rest, byCharacterId }) => {
  const skill = skills.findSkill(rest.join(' '));
  if (!skill) return { message: 'Usage: /skillremove <player#> <skill>' };
  return staffRemoveSkill(target.characterId, skill.code, byCharacterId);
});

const cmdMagicUnlock = staffCommand('/magicunlock <player#>', async ({ target, byCharacterId }) =>
  unlockMagic({ teacherCharacterId: byCharacterId, studentCharacterId: target.characterId, isStaff: true }));

const cmdSpellGive = staffCommand('/spellgive <player#> <spell name | FormID>', async ({ target, targetActorId, rest, byCharacterId }) => {
  const r = await findSpell(rest.join(' '));
  if (!r.spell) return { message: r.message };
  if (!changeSpells(targetActorId, [r.spell], true).length) return { message: `Could not give ${r.spell.name}.` };
  await audit(target.characterId, 'spells', 'give_spell', null, spellLabel(r.spell), byCharacterId);
  return { message: `Gave ${spellLabel(r.spell)}.` };
});

const SPELLGRANT_USAGE = '/spellgrant <player#> <school> <all | novice | apprentice | adept | expert | master>, or <player#> shaman off';

/** Every spell of a school at once ("all"), or up to a tier. */
const cmdSpellGrant = staffCommand(SPELLGRANT_USAGE, async ({ target, targetActorId, rest, byCharacterId }) => {
  const scope = String(rest[rest.length - 1] || '').toLowerCase();
  const skill = skills.findSkill(rest.slice(0, -1).join(' '));
  if (skill && skill.code === 'shamanism') return shamanTest(target, scope, byCharacterId);
  const tierIdx = scope === 'all' ? 4 : skills.TIERS.findIndex(t => t.key === scope || t.name.toLowerCase() === scope);
  if (!skill || !SPELL_SCHOOLS.includes(skill.code) || tierIdx < 0) {
    return { message: `Usage: ${SPELLGRANT_USAGE}. Schools: ${SPELL_SCHOOLS.map(c => skills.getSkill(c).name).join(', ')}.` };
  }
  const list = await schoolSpells(skill.code, tierIdx);
  if (!list) return { message: 'Spell list is not ready on this server yet. Try again in a minute.' };
  if (!list.length) return { message: `No ${skill.name} spells found.` };
  const given = changeSpells(targetActorId, list, true);
  await audit(target.characterId, 'spells', 'give_spell', given.length, `${skill.name} ${scope}`, byCharacterId);
  const range = scope === 'all' ? 'every tier' : (tierIdx === 0 ? 'Novice only' : `Novice to ${skills.TIERS[tierIdx].name}`);
  return { message: `Gave ${given.length} ${skill.name} spell(s), ${range}${given.length < list.length ? ` (${list.length - given.length} failed)` : ''}.` };
});

/**
 * Shaman spells without the Skaal, for staff tests: they count as a Shaman up
 * to the tier until "off" or a server restart. Their real rank is untouched.
 */
async function shamanTest(target, scope, byCharacterId) {
  const off = scope === 'off';
  const tierIdx = scope === 'all' ? 4 : skills.TIERS.findIndex(t => t.key === scope || t.name.toLowerCase() === scope);
  if (!off && tierIdx < 0) return { message: 'Usage: /spellgrant <player#> shaman <all | tier | off>' };
  let names;
  try {
    names = await deps().skaalTest(target.characterId, off ? null : tierIdx);
  } catch (err) {
    deps().logger.error('[skills] Skaal test failed:', err.message);
    return { message: 'Skaal magic is not running on this server.' };
  }
  await audit(target.characterId, 'shamanism', off ? 'skaal_test_off' : 'skaal_test_on', names.length, scope, byCharacterId);
  if (off) return { message: `Skaal test ended. They keep only what their Skaal rank gives (${names.length} spell(s)).` };
  const range = scope === 'all' ? 'every tier' : (tierIdx === 0 ? 'Novice only' : `Novice to ${skills.TIERS[tierIdx].name}`);
  return { message: `Skaal test on: ${names.length} Shaman spell(s), ${range}, Shamanism open to 99. Ends with "off" or a server restart.` };
}

const cmdSpellTake = staffCommand('/spelltake <player#> <spell name | FormID>', async ({ target, targetActorId, rest, byCharacterId }) => {
  const r = await findSpell(rest.join(' '));
  if (!r.spell) return { message: r.message };
  if (!changeSpells(targetActorId, [r.spell], false).length) return { message: `Could not take ${r.spell.name}.` };
  await audit(target.characterId, 'spells', 'take_spell', null, spellLabel(r.spell), byCharacterId);
  return { message: `Took ${spellLabel(r.spell)}.` };
});

/** A school in one go: the basics of spellcasting, a level, and for Nature its spells up to that tier. */
const cmdSchoolGive = staffCommand('/schoolgive <player#> <school> [level 1-99]', async ({ target, targetActorId, rest, byCharacterId }) => {
  const last = rest[rest.length - 1];
  const hasLevel = rest.length > 1 && /^\d+$/.test(String(last));
  const skill = skills.findSkill((hasLevel ? rest.slice(0, -1) : rest).join(' '));
  if (!skill || skill.category !== 'magic') {
    return { message: `Usage: /schoolgive <player#> <school> [level]. Schools: ${skills.skillsInCategory('magic').filter(x => !x.restricted).map(x => x.name).join(', ')}.` };
  }
  if (skill.restricted) return { message: 'Shamanism follows the Skaal Village rank; use /skaalgrant for spells.' };
  const level = hasLevel ? Number(last) : null;
  if (level !== null && (level < 1 || level > skills.MAX_EARNED_LEVEL)) return { message: `Level must be 1-${skills.MAX_EARNED_LEVEL}.` };
  const state = await loadState(target.characterId);
  if (!state.progression) return { message: 'They have not chosen their path yet (K).' };
  const lines = [];
  if (!state.progression.magicUnlocked) {
    const u = await unlockMagic({ teacherCharacterId: byCharacterId, studentCharacterId: target.characterId, isStaff: true });
    if (!u.ok) return { message: u.message };
    lines.push('taught the basics of spellcasting');
  }
  if (level !== null) {
    const l = await staffSetLevel(target.characterId, skill.code, level, byCharacterId);
    if (!l.ok) return { message: l.message };
    lines.push(`set it to level ${level}`);
  }
  if (skill.code === 'nature') {
    const row = (await loadState(target.characterId)).skills.get('nature');
    const given = changeSpells(targetActorId, natureSpellsUpTo(row ? skills.levelOfRow(row) : 1), true);
    if (given.length) {
      lines.push(`gave ${given.length} Druid spell(s)`);
      await audit(target.characterId, 'spells', 'give_spell', given.length, `Nature: ${given.join(', ')}`, byCharacterId);
    }
  }
  return { message: lines.length ? `${skill.name}: ${lines.join(', ')}.` : `They already have ${skill.name}.` };
});

const cmdAttrSet = staffCommand('/attrset <player#> <attribute> <value>', async ({ target, rest, byCharacterId }) =>
  staffSetAttribute(target.characterId, rest[0], rest[1], byCharacterId));

const cmdSkillsOf = staffCommand('/skillsof <player#>', async ({ actorId, target }) => {
  const profile = buildProfile(await loadState(target.characterId));
  for (const line of profileLines(profile)) say(actorId, line);
  if (profile.chosen) say(actorId, profile.attributes.map(a => `${a.name} ${a.value}`).join(' · '));
  return null;
});

const cmdSkillReset = staffCommand('/skillreset <player#> confirm', async ({ target, rest, byCharacterId }) => {
  if (String(rest[0] || '').toLowerCase() !== 'confirm') return { message: 'This wipes all their skills, attributes and soul level. Type: /skillreset <player#> confirm' };
  return staffReset(target.characterId, byCharacterId);
});

/**
 * Why a weapon skill does or does not raise hit damage: the server settings,
 * then per weapon skill the level, the multiplier the tooltip shows, and the
 * hidden token count wanted vs carried. Re-syncs the tokens on the way.
 */
async function cmdDamageCheck(actorId, args) {
  let target = actorId;
  const arg = String(args || '').trim();
  if (arg) {
    if (!isStaffWith(actorId)) return say(actorId, 'Staff only for another player. /damagecheck alone checks yourself.');
    const n = require('./core/character-numbers').parseCharacterNumber(arg);
    const { commands } = deps();
    target = n === null ? null : commands.getActorByCharacterNumber(n);
    if (!target) return say(actorId, `No one with number ${arg} is online.`);
  }
  const data = characterOf(target);
  if (!data) return say(actorId, 'No active character.');
  const api = deps().mp();
  let installed = null;
  try { installed = api && typeof api.getServerSettings === 'function' ? weaponDamage.settingsInstalled(api.getServerSettings()) : null; } catch { /* unknown */ }
  say(actorId, installed === false
    ? 'Damage settings: MISSING on this server. Run node scripts/weapon-damage-settings.js --write in the gamemode folder, then restart.'
    : `Damage settings: ${installed ? 'installed' : 'unknown'}.`);
  const state = await loadState(data.characterId);
  syncWeaponTokens(target, state);
  const owned = weaponSkillsOf(state);
  for (const [code, def] of Object.entries(weaponDamage.WEAPON_SKILLS)) {
    const s = owned[code];
    const ranks = s ? weaponDamage.ranksOwned(code, s.nodes) : 0;
    const mult = s ? weaponDamage.multiplier(s.value, ranks) : 1;
    const want = s ? weaponDamage.stepsFor(mult) : 0;
    let have = '?';
    try { have = Number(api.callPapyrusFunction('method', 'ObjectReference', 'GetItemCount', actorRef(target), [baseRef(def.token)])) || 0; } catch { /* unknown */ }
    say(actorId, `${code}: ${s ? `level ${s.value}, rank ${ranks}, x${mult.toFixed(2)}` : 'not learned'}; tokens ${have}/${want}`);
  }
}

function commandDefs() {
  const wrap = (fn) => (actorId, args) => Promise.resolve(fn(actorId, args)).catch((err) => {
    deps().logger.error('[skills] command failed:', err.message);
    say(actorId, 'Could not complete that. Check the server log.');
  });
  return [
    { name: '/skills', handler: wrap(cmdSkills), description: 'Your skills, levels and soul', usage: '/skills' },
    { name: '/attributes', handler: wrap(cmdAttributes), description: 'Your attributes', usage: '/attributes' },
    { name: '/damagecheck', handler: wrap(cmdDamageCheck), description: 'Check that your weapon skills raise your hit damage', usage: '/damagecheck [player#]' },
    { name: '/skillmenu', handler: wrap(cmdMenu), description: 'Open the skills menu (also K)', usage: '/skillmenu' },
    { name: '/teachmagic', handler: wrap(cmdTeachMagic), description: 'As a magic Master, teach someone the basics of spellcasting', usage: '/teachmagic <player#>' },
    { name: '/teachenchanting', handler: wrap(cmdTeachEnchanting), description: 'As a Master Enchanter, teach someone Enchanting', usage: '/teachenchanting <player#>' },
    { name: '/skillexp', handler: wrap(cmdSkillExp), description: '[Staff] Give skill or soul EXP', usage: '/skillexp <player#> <skill|soul> <amount>' },
    { name: '/skillset', handler: wrap(cmdSkillSet), description: '[Staff] Set a skill or soul level (1-99)', usage: '/skillset <player#> <skill|soul> <level>' },
    { name: '/legendary', handler: wrap(cmdLegendary), description: '[Staff] Make a skill or soul Legendary (100), with an RP bonus', usage: '/legendary <player#> <skill|soul> [bonus | off]' },
    { name: '/maxskills', handler: wrap(cmdMaxSkills), description: '[Staff] Every skill and the soul to 99 (no player#: yourself)', usage: '/maxskills [player#]' },
    { name: '/skillgrant', handler: wrap(cmdSkillGrant), description: '[Staff] Master a skill or set a mastery aside, no temple needed', usage: '/skillgrant <player#> <skill> <master|release>' },
    { name: '/skillremove', handler: wrap(cmdSkillRemove), description: '[Staff] Wipe a skill back to Novice 1', usage: '/skillremove <player#> <skill>' },
    { name: '/magicunlock', handler: wrap(cmdMagicUnlock), description: '[Staff] Unlock magic for a character', usage: '/magicunlock <player#>' },
    { name: '/schoolgive', handler: wrap(cmdSchoolGive), description: '[Staff] Open a school of magic: spellcasting, a level, and Nature\'s Druid spells up to it', usage: '/schoolgive <player#> <school> [level]' },
    { name: '/spellgive', handler: wrap(cmdSpellGive), description: '[Staff] Give a spell by name or FormID', usage: '/spellgive <player#> <spell name | FormID>' },
    { name: '/spellgrant', handler: wrap(cmdSpellGrant), description: '[Staff] Give every spell of a school, or up to a tier', usage: SPELLGRANT_USAGE },
    { name: '/spelltake', handler: wrap(cmdSpellTake), description: '[Staff] Take a spell away', usage: '/spelltake <player#> <spell name | FormID>' },
    { name: '/spellfind', handler: wrap(cmdSpellFind), description: '[Staff] Search spells by name', usage: '/spellfind <words>' },
    { name: '/attrset', handler: wrap(cmdAttrSet), description: '[Staff] Set an attribute', usage: '/attrset <player#> <attribute> <value>' },
    { name: '/skillsof', handler: wrap(cmdSkillsOf), description: '[Staff] See a character\'s skills', usage: '/skillsof <player#>' },
    { name: '/skillreset', handler: wrap(cmdSkillReset), description: '[Staff] Wipe a character\'s skills so they choose again', usage: '/skillreset <player#> confirm' }
  ];
}

// ─────────────────────────────────────────────────────────────────────────────
// F3 menu (UI events, namespace `skills:`)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The race menu can change a character's race or sex after the progression
 * was made: the base attributes follow the body the character has now.
 * @returns {Promise<boolean>} true when it changed
 */
function refreshRace(actorId) {
  const data = characterOf(actorId);
  if (!data) return Promise.resolve(false);
  return _withLock(data.characterId, async () => {
    const state = await loadState(data.characterId);
    const p = state.progression;
    const race = readRace(actorId);
    if (!p || !race || (race.raceKey === p.raceKey && race.isFemale === Boolean(p.isFemale))) return false;
    const base = skills.baseAttributes(race.raceKey, race.isFemale);
    await deps().db.query(
      'UPDATE character_progression SET race_key = ?, is_female = ?, attr_base = ? WHERE character_id = ?',
      [race.raceKey, race.isFemale ? 1 : 0, JSON.stringify(base), data.characterId]
    );
    deps().logger.log(`[skills] character ${data.characterId}: race ${p.raceKey} -> ${race.raceKey}`);
    p.raceKey = race.raceKey;
    p.isFemale = race.isFemale;
    p.base = skills.normalizeAttributes(base);
    pushToClient(actorId, state);
    return true;
  });
}

async function openPanel(actorId, extra = {}) {
  const data = characterOf(actorId);
  if (!data) return;
  try { await refreshRace(actorId); } catch (err) { deps().logger.error('[skills] race refresh failed:', err.message); }
  sendPanel(actorId, await loadState(data.characterId), extra);
}

async function handleUiEvent(actorId, uiEvent) {
  if (!uiEvent || typeof uiEvent.type !== 'string' || !uiEvent.type.startsWith('skills:')) return false;
  const data = characterOf(actorId);
  if (!data) return true;
  const d = uiEvent.data || {};
  let result = null;
  switch (uiEvent.type) {
    case 'skills:open':
      await openPanel(actorId);
      return true;
    case 'skills:close':
      return true;
    case 'skills:choose':
      result = await chooseStart(data.characterId, actorId, { skills: d.skills, profession: d.profession, combat: d.combat, armor: d.armor });
      break;
    case 'skills:master':
      result = await masterSkill(data.characterId, String(d.skill || ''));
      break;
    case 'skills:swap':
      result = await swapMastery(data.characterId, actorId, { release: Array.isArray(d.release) ? d.release.slice(0, 5) : [], master: d.master ? String(d.master) : null });
      break;
    case 'skills:class':
      result = await chooseClass(data.characterId, actorId, String(d.code || ''));
      break;
    case 'skills:chooseMagic':
      result = await chooseMagic(data.characterId, d.school);
      break;
    case 'skills:pick':
    case 'skills:buyNode':
      result = await pickNode(data.characterId, String(d.skill || ''), String(d.node || ''));
      break;
    case 'skills:spendAttributes':
      result = await spendAttributes(data.characterId, d.spend || {});
      break;
    default:
      return false;
  }
  await openPanel(actorId, { result: result ? { ok: Boolean(result.ok), message: result.message || '' } : null });
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Lifecycle
// ─────────────────────────────────────────────────────────────────────────────

let _timer = null;
let _unsubscribeActivity = null;

async function initialize(overrides = {}) {
  configure(overrides);
  const d = deps();
  rankKits.load();
  const api = d.mp();
  if (api) {
    if (typeof api.makeProperty === 'function') {
      api.makeProperty(PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
      knownSpells.register(api);
      api.makeProperty(PANEL_PROPERTY, { isVisibleByOwner: true, isVisibleByNeighbors: false, updateOwner: PANEL_UPDATE_OWNER_SNIPPET, updateNeighbor: '' });
    }
    if (typeof api.onCraft === 'function') d.logger.error('[skills] mp.onCraft already had a handler; it is replaced.');
    api.onCraft = (actorId, itemBaseId, count, recipeId) => {
      try {
        if (!itemRules.allowsCraft(actorId, itemBaseId, recipeId)) {
          itemRules.refuseCraft(actorId, itemBaseId, recipeId);
          return false;
        }
        handleCraft(actorId, itemBaseId, count, recipeId);
      } catch (err) {
        d.logger.error('[skills] craft EXP failed:', err.message);
      }
      return undefined;
    };
    if (typeof api.makeEventSource === 'function') {
      api.makeEventSource(REPORT_EVENT, REPORT_SNIPPET);
      api[REPORT_EVENT] = (pcFormId, report) => {
        handleReport(pcFormId, report).catch(err => d.logger.error('[skills] report failed:', err.message));
      };
    }
  }
  // Built in the background: reading the plugins takes a few seconds and the
  // first sync waits for nothing but the database.
  loadCatalog().then(() => {
    // Players synced before the catalog was ready get their perks now.
    for (const [actorId, characterId] of _synced) {
      const state = _states.get(characterId);
      if (state) pushToClient(actorId, state);
    }
  }).catch(err => d.logger.error('[skills] Could not read the plugins for perks/spells:', err.message));

  classService.initialize();
  loadUiBundle();
  checkDamageSettings();
  _unsubscribeActivity = skillActivity.subscribe(handleActivity);
  subscribeSoul();
  _timer = setInterval(() => { tick().catch(err => d.logger.error('[skills] tick failed:', err.message)); }, 2000);
  if (typeof _timer.unref === 'function') _timer.unref();
}

function shutdown() {
  if (_timer) clearInterval(_timer);
  _timer = null;
  if (_unsubscribeActivity) _unsubscribeActivity();
  _unsubscribeActivity = null;
  classService.shutdown();
  for (const [svc, event, handler] of _soulHandlers.splice(0)) {
    if (typeof svc.offSoulEvent === 'function') svc.offSoulEvent(event, handler);
  }
  const api = deps().mp();
  if (api && api[REPORT_EVENT]) api[REPORT_EVENT] = undefined;
  if (api && api.onCraft) api.onCraft = undefined;
}

function _resetForTest() {
  _templeCells = null;
  _states.clear();
  _locks.clear();
  _lastAward.clear();
  _recipeSkill.clear();
  _synced.clear();
  _sentPerks.clear();
  _uiSent.clear();
  _uiBundle = null;
  _loading = new Set();
  _deps = null;
  setCatalog(EMPTY_CATALOG);
}

/** Perk editor ids the server resolved at boot: the ones a rank can be given live. */
function knownPerkEditorIds() {
  return [..._catalog.perkByEditorId.keys()].sort();
}

/** A perk the player's game was given for this character. */
function hasPerk(characterId, perkId) {
  const perks = _sentPerks.get(characterId);
  return Boolean(perks && perks.has(perkId));
}

module.exports = {
  hasPerk,
  hitExp,
  MODULE_ID,
  refreshRace,
  knownPerkEditorIds,
  syncWeaponTokens,
  weaponSkillsOf,
  checkDamageSettings,
  FLAG,
  PROPERTY,
  PANEL_PROPERTY,
  REPORT_EVENT,
  PERMISSION,
  EXP_RULES,
  SOUL_EXP,
  PROFESSION_TO_SKILL,
  UPDATE_OWNER_SNIPPET,
  REPORT_SNIPPET,
  PANEL_UPDATE_OWNER_SNIPPET,
  skillForWeaponType,
  skillForWeightClass,
  CEF_INJECTOR,
  configure,
  setCatalog,
  loadUiBundle,
  loadState,
  refreshShamanism,
  buildProfile,
  buildClientPayload,
  chooseStart,
  chooseMagic,
  chooseClass,
  classOf,
  awardExp,
  awardSoulExp,
  masterSkill,
  swapMastery,
  pickNode,
  templeAt,
  spendAttributes,
  unlockMagic,
  unlockEnchanting,
  taughtOf,
  staffSetLevel,
  staffMaxAll,
  staffSetLegendary,
  staffGrantSkill,
  staffRemoveSkill,
  staffSetAttribute,
  staffReset,
  storeModReport,
  handleReport,
  handleActivity,
  handleUiEvent,
  skillLevel,
  hasUnlock,
  perkBonus,
  luckBonus,
  specializationOf,
  craftPerks,
  canMine,
  canHarvestCreature,
  hasMasteredNow,
  refresh,
  tick,
  commandDefs,
  initialize,
  handleCraft,
  shutdown,
  _resetForTest
};
