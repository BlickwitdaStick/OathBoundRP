/**
 * core/tamed-client.js — what runs in the players' games for tamed animals
 *
 * TAMED_UPDATE runs in every game near an animal with the obTamed property:
 *   { id, name, keeper, mode, rider, fights } on a tamed one, where keeper is
 *   the actor whose game runs it (its rider, else its owner when near, else 0:
 *   whoever is near) and mode is follow or stay;
 *   { calm: true } on a wild one while someone tries to tame it.
 *
 * RIDE_UPDATE runs in the rider's own game with obRiding { mount, at, up } or
 * { off: true, at }: it waits until this game runs the mount and has it
 * standing for its rider, then the player mounts it by the game's own riding.
 *
 * SOURCE sends every change between riding and not riding, and gets the rider
 * off with E: tamed animals are blocked for the game's own E, which is also
 * how the game gets off a mount. What stands beside
 * the player, the prompt and E/G/H come from the server and look-keys-service.js.
 */
'use strict';

/** The follow package of the game's own followers. */
const FOLLOW_PACKAGE = 0x5c84b;
const PLAYER_FACTION = 0xdb1;
/** E means something else while one of these is open. */
const MENUS = ['BarterMenu', 'Book Menu', 'Console', 'ContainerMenu', 'Dialogue Menu', 'FavoritesMenu', 'InventoryMenu',
  'Journal Menu', 'Loading Menu', 'MagicMenu', 'MapMenu', 'Sleep/Wait Menu', 'StatsMenu', 'TweenMenu'];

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
      sp.storage['obRidden'] = v.rider ? remoteId : 0;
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
  if (!st || st.at !== v.at) { st = { at: v.at, from: t, tried: 0, done: false, why: '' }; ctx.state.obRide = st; sp.storage['obMount'] = v.mount || 0; }
  if (st.done || t - st.tried < 300) return;
  st.tried = t;
  var pl = sp.Game.getPlayer();
  if (!pl) return;
  try {
    if (v.off) { st.done = true; if (pl.isOnMount()) pl.dismount(); return; }
    if (pl.isOnMount()) { st.done = true; return; }
    if (t - st.from > 8000) { st.done = true; sp.storage['obRideWhy'] = st.why || 'no reason'; return; }
    if (st.asked && t - st.asked < 3000) return;
    var hosted = sp.storage['hosted'];
    if (!Array.isArray(hosted) || (hosted.indexOf(v.mount) === -1 && hosted.indexOf(v.mount + 0x100000000) === -1)) { st.why = 'this game does not run the animal'; return; }
    // Changing its orders halfway up can throw the player off again.
    if (sp.storage['obRidden'] !== v.mount && t - st.from < 3000) { st.why = 'the animal has no rider yet'; return; }
    var local = ctx.getFormIdInClientFormat(v.mount);
    var ref = local ? sp.ObjectReference.from(sp.Game.getFormEx(local)) : null;
    var ac = ref ? sp.Actor.from(ref) : null;
    if (!ac || !ref.is3DLoaded() || ac.isDead()) { st.why = 'the animal is not there or dead'; return; }
    st.asked = t;
    st.why = 'the game did not let the player on, sit state ' + pl.getSitState() + (ac.isBeingRidden() ? ', already ridden' : '');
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
  var sp = ctx.sp, st = ctx.state.obAnimals = { riding: false, at: 0, upAt: 0, downAt: 0 };
  ctx.sendEvent({ kind: 'hello' });
  sp.on('update', function () {
    if (ctx._expired) return;
    var t = Date.now();
    if (t - st.at < 200) return;
    st.at = t;
    var pl = sp.Game.getPlayer();
    var riding = !!(pl && pl.isOnMount());
    var why = sp.storage['obRideWhy'];
    if (why) { sp.storage['obRideWhy'] = ''; ctx.sendEvent({ kind: 'stuck', why: why }); }
    // Off only when it lasts: a moment without it while climbing up is not getting off.
    if (riding) st.downAt = 0; else if (st.riding && !st.downAt) st.downAt = t;
    if (riding ? !st.riding : st.riding && t - st.downAt >= 600) {
      st.riding = riding;
      st.upAt = riding ? t : 0;
      ctx.sendEvent({ kind: 'mount', on: riding });
    }
    if (!riding) { st.offAt = 0; return; }
    if (!st.offAt || st.pushed || t - st.offAt < 2500) return;
    // Still up: the way the game does it, E on the mount itself.
    st.pushed = true;
    try {
      var mount = sp.storage['obMount'];
      var local = mount ? ctx.getFormIdInClientFormat(mount) : 0;
      var ref = local ? sp.ObjectReference.from(sp.Game.getFormEx(local)) : null;
      if (!ref) return;
      ref.blockActivation(false);
      ref.activate(pl, true);
      ref.blockActivation(true);
    } catch (e) { sp.printConsole('[animals]', e && e.message ? e.message : String(e)); }
  });
  var menus = ${JSON.stringify(MENUS)};
  sp.on('buttonEvent', function (e) {
    if (ctx._expired || !e || !e.isDown || !st.riding) return;
    if (e.userEventName !== 'Activate' && !(e.device === 0 && e.code === 18)) return;
    var t = Date.now();
    // Climbing up takes a while: E pressed again meanwhile must not undo it.
    if (t - st.upAt < 3000 || (st.offAt && t - st.offAt < 4000)) return;
    try {
      if (sp.Ui.isTextInputEnabled()) return;
      for (var i = 0; i < menus.length; i++) if (sp.Ui.isMenuOpen(menus[i])) return;
      if (sp.browser && typeof sp.browser.isFocused === 'function' && sp.browser.isFocused()) return;
    } catch (err) {}
    st.offAt = t;
    st.pushed = false;
    sp.once('update', function () { try { var pl = sp.Game.getPlayer(); if (pl && pl.isOnMount()) pl.dismount(); } catch (err) {} });
  });
`;

module.exports = { TAMED_UPDATE, RIDE_UPDATE, SOURCE, FOLLOW_PACKAGE };
