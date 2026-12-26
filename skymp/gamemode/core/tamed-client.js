/**
 * core/tamed-client.js — what runs in the players' games for tamed animals
 *
 * TAMED_UPDATE runs in every game near an animal with the obTamed property:
 *   { id, name, keeper, mode, rider, fights } on a tamed one, where keeper is
 *   the actor whose game runs it (its rider, else its owner when near, else 0:
 *   whoever is near) and mode is follow or stay;
 *   { calm: true } on a wild one while someone tries to tame it.
 *
 * RIDE_UPDATE runs in the rider's own game with obRiding { mount, at } or
 * { off: true, at }: it waits until this game runs the mount, then the player
 * mounts it by the game's own riding.
 *
 * SOURCE sends what animal the player looks at, E/G/H on it, and every change
 * between riding and not riding. The game's crosshair skips most living
 * animals, so when it has nothing the one nearest the middle of the screen
 * counts. What is looked at is kept in sp.storage for PROMPT_UPDATE: an event
 * source and a property never share their ctx.state.
 */
'use strict';

/** The follow package of the game's own followers. */
const FOLLOW_PACKAGE = 0x5c84b;
const PLAYER_FACTION = 0xdb1;
/** A little less than the reach the server allows. */
const LOOK_RANGE = 330;
const KEYS = Object.freeze({ E: 18, G: 34, H: 35 });

const TAMED_UPDATE = `
  if (!ctx.refr) return;
  var v = ctx.value, sp = ctx.sp, t = Date.now();
  var remoteId = ctx.getFormIdInServerFormat(ctx.refr.getFormID());
  var hosted = sp.storage['hosted'];
  var isHosted = Array.isArray(hosted) && (hosted.indexOf(remoteId) !== -1 || hosted.indexOf(remoteId + 0x100000000) !== -1);
  var ac = sp.Actor.from(ctx.refr);
  if (!ac) return;
  if (!v || !v.id) {
    try {
      if (v && v.calm && isHosted) {
        if (ctx.state.obCalm === undefined) ctx.state.obCalm = ac.getActorValue('Aggression');
        if (t - (ctx.state.obCalmAt || 0) < 500) return;
        ctx.state.obCalmAt = t;
        ac.setActorValue('Aggression', 0);
        ac.stopCombat();
        ac.setDontMove(true);
      } else if (ctx.state.obCalm !== undefined) {
        ac.setDontMove(false);
        ac.setActorValue('Aggression', ctx.state.obCalm);
        ctx.state.obCalm = undefined;
      }
    } catch (e) {}
    return;
  }
  if (ctx.state.obName !== v.name) {
    ctx.state.obName = v.name;
    try { ctx.refr.setDisplayName(v.name, true); } catch (e) {}
  }
  var me = ctx.getMyFormIdInServerFormat();
  var mine = v.keeper === me;
  var blocked = sp.storage['obSummonNotMine'];
  if (!blocked) { blocked = {}; sp.storage['obSummonNotMine'] = blocked; }
  var pkg = function () { return sp.Package.from(sp.Game.getFormEx(${FOLLOW_PACKAGE})); };
  var unfollow = function () {
    var p = pkg();
    if (p && sp.ActorUtil) sp.ActorUtil.removePackageOverride(ac, p);
    ac.setPlayerTeammate(false, false);
  };
  if (v.keeper && !mine) {
    blocked[remoteId] = true;
    if (ctx.state.obKept) { ctx.state.obKept = null; try { unfollow(); ac.setDontMove(false); } catch (e) {} }
    if (isHosted) sp.storage['hosted'] = hosted.filter(function (x) { return x !== remoteId && x !== remoteId + 0x100000000; });
    return;
  }
  delete blocked[remoteId];
  if (!isHosted) {
    ctx.state.obKept = null;
    if (mine && t - (ctx.state.obHostAt || 0) > 1000) {
      ctx.state.obHostAt = t;
      var attempts = sp.storage['hostAttempts'];
      if (Array.isArray(attempts) && attempts.indexOf(remoteId) === -1) attempts.push(remoteId);
    }
    return;
  }
  if (t - (ctx.state.obAt || 0) < 1000) return;
  ctx.state.obAt = t;
  if (ac.isDead()) return;
  var pl = sp.Game.getPlayer();
  if (!pl) return;
  var follows = mine && v.mode === 'follow' && !v.rider;
  var want = remoteId + (v.rider ? ':ridden' : follows ? ':follow' : ':stay');
  try {
    if (ctx.state.obKept !== want) {
      var fresh = !ctx.state.obKept;
      ctx.state.obKept = want;
      ctx.state.obFar = 0;
      if (fresh) {
        ac.stopTranslation();
        ac.clearKeepOffsetFromActor();
        ac.removeFromAllFactions();
        var pf = sp.Faction.from(sp.Game.getFormEx(${PLAYER_FACTION}));
        if (pf) ac.setFactionRank(pf, 0);
        ac.setActorValue('Confidence', v.fights ? 4 : 1);
        ac.setRelationshipRank(pl, 3);
        ac.ignoreFriendlyHits(true);
        ac.stopCombat();
      }
      ac.setActorValue('Aggression', v.fights && follows ? 1 : 0);
      ac.setActorValue('Assistance', v.fights && follows ? 2 : 0);
      if (follows) {
        var bodies = sp.storage['obSummonBodies'] || {};
        var base = ctx.refr.getBaseObject();
        bodies[ac.getFormID()] = { remote: remoteId, base: base ? base.getFormID() : 0 };
        sp.storage['obSummonBodies'] = bodies;
        ac.setDontMove(false);
        ac.setActorValue('WaitingForPlayer', 0);
        if (v.fights) ac.setPlayerTeammate(true, false);
        var p = pkg();
        if (p && sp.ActorUtil) sp.ActorUtil.addPackageOverride(ac, p, 100, 0);
      } else {
        unfollow();
        ac.setDontMove(!v.rider);
      }
      ac.evaluatePackage();
    }
    if (!follows || ac.isBeingRidden() || ac.isInCombat()) { ctx.state.obFar = 0; return; }
    if (ac.getDistance(pl) < 3000) { ctx.state.obFar = 0; return; }
    if (!ctx.state.obFar) { ctx.state.obFar = t; return; }
    if (t - ctx.state.obFar < 4000) return;
    ctx.state.obFar = 0;
    var rad = pl.getAngleZ() * Math.PI / 180;
    ac.moveTo(pl, -300 * Math.sin(rad), -300 * Math.cos(rad), 0, false);
    ac.evaluatePackage();
  } catch (e) {
    if (!ctx.state.obSaid) { ctx.state.obSaid = true; sp.printConsole('[animals]', e && e.message ? e.message : String(e)); }
  }
`;

const RIDE_UPDATE = `
  var v = ctx.value, sp = ctx.sp, t = Date.now();
  if (!v || !v.at) return;
  var st = ctx.state.obRide;
  if (!st || st.at !== v.at) { st = { at: v.at, from: t, tried: 0, done: false }; ctx.state.obRide = st; }
  if (st.done || t - st.tried < 300) return;
  st.tried = t;
  var pl = sp.Game.getPlayer();
  if (!pl) return;
  try {
    if (v.off) { st.done = true; if (pl.isOnMount()) pl.dismount(); return; }
    if (pl.isOnMount() || t - st.from > 8000) { st.done = true; return; }
    if (st.asked && t - st.asked < 2500) return;
    var hosted = sp.storage['hosted'];
    if (!Array.isArray(hosted) || (hosted.indexOf(v.mount) === -1 && hosted.indexOf(v.mount + 0x100000000) === -1)) return;
    var local = ctx.getFormIdInClientFormat(v.mount);
    var ref = local ? sp.ObjectReference.from(sp.Game.getFormEx(local)) : null;
    var ac = ref ? sp.Actor.from(ref) : null;
    if (!ac || !ref.is3DLoaded() || ac.isDead()) return;
    st.asked = t;
    if (pl.isWeaponDrawn()) pl.sheatheWeapon();
    ac.stopTranslation();
    ac.clearKeepOffsetFromActor();
    ac.setDontMove(false);
    ref.blockActivation(false);
    ref.activate(pl, true);
    ref.blockActivation(true);
  } catch (e) { st.done = true; sp.printConsole('[animals]', e && e.message ? e.message : String(e)); }
`;

const SOURCE = `
  var sp = ctx.sp, st = ctx.state.obAnimals = { target: 0, riding: false, at: 0 };
  var menus = ['BarterMenu','Book Menu','Console','ContainerMenu','Crafting Menu','Dialogue Menu','FavoritesMenu','InventoryMenu','Journal Menu',
    'Loading Menu','Lockpicking Menu','MagicMenu','MapMenu','RaceSex Menu','Sleep/Wait Menu','StatsMenu','TweenMenu'];
  var busy = function () {
    try { if (sp.Ui.isTextInputEnabled()) return true; } catch (e) {}
    try { if (sp.browser.isFocused()) return true; } catch (e) {}
    for (var i = 0; i < menus.length; i++) { try { if (sp.Ui.isMenuOpen(menus[i])) return true; } catch (e) {} }
    return false;
  };
  var player = null;
  var isAnimal = function (a) {
    if (!a || a.isDead() || a.isDisabled()) return false;
    if (!player) player = sp.Keyword.getKeyword('ActorTypeNPC');
    return !(player && a.hasKeyword(player));
  };
  var inFront = function () {
    var view = sp.storage['view'], pl = sp.Game.getPlayer();
    if (!view || !view.getFormViews || !pl) return null;
    var all = view.getFormViews(), n = all.getFormViewsArrayLength(), best = null, least = 1;
    for (var i = 0; i < n; i++) {
      var f = all.getNthFormView(i);
      var local = f ? f.getLocalRefrId() : 0;
      if (!local || local < 0xff000000) continue;
      var a = sp.Actor.from(sp.Game.getFormEx(local));
      if (!a) continue;
      var away = pl.getDistance(a);
      if (!(away <= ${LOOK_RANGE}) || !a.is3DLoaded() || !isAnimal(a)) continue;
      var half = Math.max(10, Math.min(70, (a.getHeight() || 80) / 2));
      var p = sp.worldPointToScreenPoint([a.getPositionX(), a.getPositionY(), a.getPositionZ() + half])[0];
      if (!p || p[2] <= 0) continue;
      var off = Math.hypot((p[0] - 0.5) * 1.78, p[1] - 0.5);
      if (off < (away < 170 ? 0.4 : 0.25) && off < least) { least = off; best = a; }
    }
    return best;
  };
  var crosshair = function () { try { return sp.Game.getCurrentCrosshairRef() || null; } catch (e) { return null; } };
  var animal = function () {
    if (st.riding || busy()) return 0;
    try {
      var ref = crosshair();
      var a = ref ? sp.Actor.from(ref) : inFront();
      return isAnimal(a) ? ctx.getFormIdInServerFormat(a.getFormID()) || 0 : 0;
    } catch (e) {
      if (!st.said) { st.said = true; sp.printConsole('[animals]', e && e.message ? e.message : String(e)); }
      return 0;
    }
  };
  sp.storage['obAnimalTarget'] = 0;
  ctx.sendEvent({ kind: 'hello' });
  sp.on('update', function () {
    if (ctx._expired) return;
    var t = Date.now();
    if (t - st.at < 200) return;
    st.at = t;
    try {
      var pl = sp.Game.getPlayer();
      var riding = !!(pl && pl.isOnMount());
      if (riding !== st.riding) { st.riding = riding; ctx.sendEvent({ kind: 'mount', on: riding }); }
    } catch (e) {}
    var id = animal();
    if (id === st.target) return;
    st.target = id;
    sp.storage['obAnimalTarget'] = id;
    ctx.sendEvent({ kind: 'target', target: id });
    // With something else under the crosshair, look-keys draws its own prompt.
    if (!id && !crosshair()) sp.browser.executeJavaScript('window.handleLookKeys && window.handleLookKeys({"keys":[]})');
  });
  sp.on('buttonEvent', function (e) {
    if (ctx._expired || !e || !e.isDown || e.device !== 0 || !st.target || st.riding || busy()) return;
    var key = e.code === ${KEYS.E} ? 'E' : e.code === ${KEYS.G} ? 'G' : e.code === ${KEYS.H} ? 'H' : null;
    if (key) ctx.sendEvent({ kind: 'key', key: key, target: st.target });
  });
`;

/** The prompt is drawn again and again while it holds: look-keys clears it for any creature. */
const PROMPT_UPDATE = `
  var v = ctx.value;
  if (!v || !v.target || ctx.sp.storage['obAnimalTarget'] !== v.target) return;
  var t = Date.now();
  if (ctx.state.obPromptAt === v.sentAt && t - (ctx.state.obPromptDrawn || 0) < 400) return;
  ctx.state.obPromptAt = v.sentAt;
  ctx.state.obPromptDrawn = t;
  ctx.sp.browser.executeJavaScript('window.handleLookKeys && window.handleLookKeys(' + JSON.stringify({ kind: 'animal', name: v.name, keys: v.keys }) + ')');
`;

module.exports = { TAMED_UPDATE, RIDE_UPDATE, SOURCE, PROMPT_UPDATE, FOLLOW_PACKAGE, KEYS };
