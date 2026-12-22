/**
 * core/harvest-bar.js
 *
 * The small bar over the wait when a player picks a plant or harvests a crop,
 * shown by the player's own game so it starts with the animation.
 *
 * Immersive Interactions (ImmersiveInteractions.esp, AR_QuestScript.fHarvest)
 * plays the animation first and only activates the plant when it is over, so
 * the server hears of a harvest after the animation. A bar sent from the
 * server came too late. This snippet runs on the client
 * (mp.makeEventSource), never sends anything, and times the bar as the mod
 * does:
 *   - plants on the mod's quick list (AR_FormList: hanging moss and herbs,
 *     salmon, coin purses), or AR_SlowAlchemy set to 2: 0.7s;
 *   - the rest: the player's Alchemy sets it, 3.0s below 15 down to 1.0s at
 *     85 and up;
 * The bar starts on the key press, as the mod's animation does, and shows on
 * every harvest. While it runs the player stands still and cannot use
 * anything else: an idle does not start on a moving player, and the mod skips
 * its animation when a second plant is used before the first is done.
 * In third person with no weapon out, if the pickup has not started
 * ANIM_CHECK_MS after the press (QUICK_CHECK_MS for the quick take), the kneel
 * (or the quick take) is played here.
 * The globals are read when the key is pressed, so an MCM change is followed.
 */

'use strict';

const EVENT_SOURCE = '_onHarvestBar';
const PLUGIN = 'ImmersiveInteractions.esp';
const FORMS = Object.freeze({
  quickList: 0x801,
  slowAlchemy: 0x3d40a,
  noFirstPerson: 0xb1b36
});
const QUICK_MS = 700;
/** The game must see the key press before Activate is switched off. */
const LOCK_AFTER_MS = 120;
const ANIM_CHECK_MS = 500;
const QUICK_CHECK_MS = 200;

/** Seconds of the animation for an Alchemy value, as fHarvest has it. */
function searchSeconds(alchemy) {
  const a = Number(alchemy) || 0;
  if (a < 15) return 3.0;
  if (a > 14 && a < 35) return 2.5;
  if (a > 34 && a < 50) return 2.0;
  if (a > 49 && a < 65) return 1.6;
  if (a < 85) return 1.3;
  return 1.0;
}

function buildSnippet(cropRe, alchemyRe = /(?!)/) {
  return `
  if (!ctx.state.oathboundHarvestBar) {
    ctx.state.oathboundHarvestBar = true;
    const sp = ctx.sp;
    const CROP = new RegExp(${JSON.stringify(cropRe.source)}, 'i');
    const ALCHEMY = new RegExp(${JSON.stringify(alchemyRe.source)}, 'i');
    const FORMS = ${JSON.stringify(FORMS)};
    const searchSeconds = ${searchSeconds.toString()};
    let busyUntil = 0;
    let run = null;

    // The pickup played: nothing to add. Only notes it, no game calls here.
    try {
      sp.hooks.sendAnimationEvent.add({
        enter: () => {},
        leave: (c) => {
          if (run && c.animationSucceeded && /^(IdleKneeling|AO_IdleTake|IdleTake)/i.test(c.animEventName)) run.played = true;
        }
      }, 0x14, 0x14);
    } catch (_) {}

    const form = (id) => { try { return sp.Game.getFormFromFile(id, ${JSON.stringify(PLUGIN)}); } catch (_) { return null; } };
    const glob = (id, fallback) => {
      try {
        const g = sp.GlobalVariable.from(form(id));
        return g ? g.getValue() : fallback;
      } catch (_) { return fallback; }
    };
    const blocked = () => {
      try { if (sp.Ui.isTextInputEnabled()) return true; } catch (_) {}
      try { if (sp.browser.isFocused()) return true; } catch (_) {}
      for (const m of ['InventoryMenu', 'ContainerMenu', 'MagicMenu', 'MapMenu', 'Console', 'Dialogue Menu', 'TweenMenu', 'Journal Menu']) {
        try { if (sp.Ui.isMenuOpen(m)) return true; } catch (_) {}
      }
      return false;
    };
    // Same plants as the server's world-theft-service isPlant: any flora, or
    // a tree that gives an ingredient.
    const plantUnderCrosshair = () => {
      const ref = sp.Game.getCurrentCrosshairRef();
      if (!ref || ref.isHarvested()) return null;
      const base = ref.getBaseObject();
      if (!base) return null;
      const type = base.getType();
      let ingredient = null;
      if (type === 39) {
        const f = sp.Flora.from(base);
        ingredient = f ? f.getIngredient() : null;
      } else if (type === 38) {
        const t = sp.TreeObject.from(base);
        ingredient = t ? t.getIngredient() : null;
        if (!ingredient) return null;
      } else {
        return null;
      }
      const name = String(base.getName() || '');
      const ingName = ingredient ? String(ingredient.getName() || '') : '';
      const crop = !ALCHEMY.test(name + ' ' + ingName) && (CROP.test(name) || CROP.test(ingName));
      return { base, label: (crop ? 'Harvesting' : 'Picking') + (name ? ' ' + name : '') };
    };
    const show = (ms, label) => {
      if (!(ms >= 200)) return;
      busyUntil = Date.now() + ms;
      try {
        sp.browser.executeJavaScript('window.showProgressBar && window.showProgressBar(' + JSON.stringify({ ms: Math.round(ms), label }) + ')');
      } catch (_) {}
    };

    sp.on('buttonEvent', (e) => {
      if (!e || e.userEventName !== 'Activate' || !e.isDown) return;
      if (Date.now() < busyUntil || blocked()) return;
      try {
        const plant = plantUnderCrosshair();
        if (!plant) return;
        const player = sp.Game.getPlayer();
        const slow = glob(FORMS.slowAlchemy, 1);
        let animate = sp.Game.getCameraState() !== 0;
        try { if (player.isWeaponDrawn() || player.isSneaking()) animate = false; } catch (_) {}
        let quick = slow === 2;
        if (!quick) {
          try { const list = sp.FormList.from(form(FORMS.quickList)); quick = Boolean(list && list.hasForm(plant.base)); } catch (_) {}
        }
        const ms = quick ? ${QUICK_MS} : searchSeconds(player.getActorValue('Alchemy')) * 1000;
        const now = Date.now();
        run = { at: now, end: now + ms, quick, animate, played: false, checked: false, mine: false, tried: false, locked: false };
        show(ms, plant.label);
      } catch (_) {}
    });

    sp.on('update', () => {
      const r = run;
      if (!r) return;
      const now = Date.now();
      const since = now - r.at;
      if (now >= r.end) {
        run = null;
        try { if (r.locked) sp.Game.enablePlayerControls(true, false, false, false, false, false, true, false, 0); } catch (_) {}
        try { if (r.mine) sp.Debug.sendAnimationEvent(sp.Game.getPlayer(), 'IdleForceDefaultState'); } catch (_) {}
        return;
      }
      if (!r.tried && since >= ${LOCK_AFTER_MS}) {
        r.tried = true;
        try {
          // Already held by something else (downed, a cell): not ours to free.
          if (sp.Game.isMovementControlsEnabled()) {
            r.locked = true;
            sp.Game.disablePlayerControls(true, false, false, false, false, false, true, false, 0);
          }
        } catch (_) {}
      }
      if (!r.checked && since >= (r.quick ? ${QUICK_CHECK_MS} : ${ANIM_CHECK_MS})) {
        r.checked = true;
        if (!r.animate || r.played) return;
        r.mine = true;
        try { sp.Debug.sendAnimationEvent(sp.Game.getPlayer(), r.quick ? 'IdleTake' : 'IdleKneelingEnter'); } catch (_) {}
      }
    });
  }
`;
}

let _installed = false;

/** @param {{makeEventSource?: Function, [key: string]: any}} mpApi */
function install(mpApi, cropRe, logger = console, alchemyRe) {
  if (_installed) return true;
  if (!mpApi || typeof mpApi.makeEventSource !== 'function') {
    logger.warn('[harvest-bar] mp.makeEventSource unavailable; no bar while harvesting.');
    return false;
  }
  mpApi.makeEventSource(EVENT_SOURCE, buildSnippet(cropRe, alchemyRe));
  // The snippet never sends; this only keeps a stray event from throwing.
  mpApi[EVENT_SOURCE] = () => {};
  _installed = true;
  return true;
}

module.exports = { EVENT_SOURCE, FORMS, QUICK_MS, LOCK_AFTER_MS, ANIM_CHECK_MS, searchSeconds, buildSnippet, install };
