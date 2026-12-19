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
 *     salmon, coin purses), or AR_SlowAlchemy set to 2: 0.7s, started at once;
 *   - the rest: the player's Alchemy sets it, 3.0s below 15 down to 1.0s at
 *     85 and up. The mod disables camera switching just before the animation,
 *     so the bar starts there;
 *   - first person with AR_NoFirstPerson on: no animation, no bar.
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
/** How long after the key press the animation can still start. */
const ARM_MS = 2500;
const QUICK_MS = 700;

/** Seconds of the animation for an Alchemy value, as fHarvest has it. */
function searchSeconds(alchemy) {
  const a = Number(alchemy) || 0;
  if (a < 15) return 3.0;
  if (a > 14 && a < 35) return 2.5;
  if (a > 34 && a < 50) return 2.0;
  if (a > 49 && a < 65) return 1.6;
  if (a > 65 && a < 85) return 1.3;
  if (a > 84) return 1.0;
  return 0;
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
    let pending = null;
    let busyUntil = 0;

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
        const firstPerson = sp.Game.getCameraState() === 0;
        if (firstPerson && glob(FORMS.noFirstPerson, 1) === 1) return;
        let quick = glob(FORMS.slowAlchemy, 1) === 2;
        if (!quick) {
          try { const list = sp.FormList.from(form(FORMS.quickList)); quick = Boolean(list && list.hasForm(plant.base)); } catch (_) {}
        }
        if (quick) { pending = null; show(${QUICK_MS}, plant.label); return; }
        const alchemy = sp.Game.getPlayer().getActorValue('Alchemy');
        let camWas = true;
        try { camWas = sp.Game.isCamSwitchControlsEnabled(); } catch (_) {}
        pending = { label: plant.label, ms: searchSeconds(alchemy) * 1000, camWas, until: Date.now() + ${ARM_MS} };
        // Camera switching already off: no start to wait for.
        if (!camWas && !firstPerson) { show(pending.ms, pending.label); pending = null; }
      } catch (_) { pending = null; }
    });

    sp.on('update', () => {
      if (!pending) return;
      if (Date.now() > pending.until) { pending = null; return; }
      let enabled = true;
      try { enabled = sp.Game.isCamSwitchControlsEnabled(); } catch (_) { return; }
      if (pending.camWas && !enabled) {
        const p = pending;
        pending = null;
        show(p.ms, p.label);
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

module.exports = { EVENT_SOURCE, FORMS, QUICK_MS, ARM_MS, searchSeconds, buildSnippet, install };
