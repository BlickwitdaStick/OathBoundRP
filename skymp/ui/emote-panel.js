/**
 * emote-panel.js — emotes and animations (F4)
 *
 * Click one and the menu closes and your character plays it; the game sends
 * it to everyone near through the animation sync. "Stop" ends any emote.
 * The list matches gamemode/core/emotes.js (a test keeps them equal); the
 * client refuses anything not on it.
 */

(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.EmotePanelData = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const STOP = 'IdleForceDefaultState';

  const CATEGORIES = [
    { name: 'Gestures', emotes: [
      ['Wave', 'IdleWave'],
      ['Salute', 'IdleSalute'],
      ['Applaud', 'IdleApplaud2'],
      ['Cheer', 'IdleApplaud4'],
      ['Slow clap', 'IdleApplaudSarcastic'],
      ['Laugh', 'IdleLaugh'],
      ['Nervous', 'IdleNervous'],
      ['Agitated', 'IdleCiceroAgitated'],
      ['Delighted', 'IdleCiceroHappy'],
      ['Point', 'IdlePointFar_01'],
      ['Point close', 'IdlePointClose'],
      ['Look far', 'IdleLookFar'],
      ['Wipe brow', 'IdleWipeBrow'],
      ['Examine', 'IdleExamine'],
      ['Scratch', 'idleScratch'],
      ['Surrender', 'IdleSurrender']
    ] },
    { name: 'Rest', emotes: [
      ['Sit cross-legged', 'IdleSitCrossLeggedEnter'],
      ['Sit on a ledge', 'IdleSitLedgeEnter'],
      ['Kneel', 'IdleKneelingEnter'],
      ['Lie down', 'IdleLayDownEnter'],
      ['Lean on a table', 'IdleLeanTableEnter'],
      ['Lean on a counter', 'IdleCounterStart'],
      ['Bound, kneeling', 'IdleBoundKneesStart']
    ] },
    { name: 'Prayer', emotes: [
      ['Pray', 'IdlePray'],
      ['Pray, crouched', 'IdlePrayCrouchedEnter'],
      ['Kneel for a blessing', 'IdleBlessingKneelEnter']
    ] },
    { name: 'Activities', emotes: [
      ['Warm hands', 'IdleWarmHandsStanding'],
      ['Warm hands, crouched', 'IdleWarmHandsCrouched'],
      ['Rub arms', 'IdleWarmArms'],
      ['Study', 'IdleStudy'],
      ['Read a book', 'IdleBook_Read'],
      ['Read a note', 'IdleNoteRead'],
      ['Drink', 'IdleDrink'],
      ['Drink, standing', 'idleDrinkingStandingStart'],
      ['Eat, standing', 'idleEatingStandingStart'],
      ['Drink a potion', 'IdleDrinkPotion'],
      ['Search the ground', 'idlePickAtGround'],
      ['Hammer a wall', 'IdleHammerWallEnter']
    ] },
    { name: 'Music and dance', emotes: [
      ['Play the lute', 'IdleLuteStart'],
      ['Play the drum', 'IdleDrumStart'],
      ['Play the flute', 'IdleFluteStart'],
      ['Dance', 'IdleCiceroDance1'],
      ['Dance, wild', 'IdleCiceroDance2'],
      ['Dance, jig', 'IdleCiceroDance3']
    ] }
  ];

  if (typeof document === 'undefined') return { STOP, CATEGORIES };

  const state = { open: false, openedAt: 0, filter: '' };
  const OPEN_KEY_GUARD_MS = 400;

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function play(event) {
    close();
    sendUiEvent('emote:play', { event });
  }

  function renderList() {
    const list = $('em-list');
    if (!list) return;
    list.innerHTML = '';
    const q = state.filter.trim().toLowerCase();
    for (const cat of CATEGORIES) {
      const shown = cat.emotes.filter((e) => !q || e[0].toLowerCase().includes(q));
      if (!shown.length) continue;
      list.appendChild(el('div', 'em-category', cat.name));
      const grid = el('div', 'em-grid');
      for (const [label, event] of shown) {
        const b = el('button', 'em-emote', label);
        b.type = 'button';
        b.onclick = () => play(event);
        grid.appendChild(b);
      }
      list.appendChild(grid);
    }
  }

  function build() {
    const root = $('emote-panel');
    if (!root || $('em-shell')) return;
    const shell = el('div', 'em-shell');
    shell.id = 'em-shell';
    const close = el('button', 'em-close', '×');
    close.type = 'button';
    close.onclick = () => closePanel();
    shell.appendChild(close);
    shell.appendChild(el('h2', 'em-title', 'Emotes'));
    const search = el('input', 'em-search');
    search.id = 'em-search';
    search.placeholder = 'Search';
    search.oninput = () => { state.filter = search.value; renderList(); };
    shell.appendChild(search);
    const list = el('div', 'em-list');
    list.id = 'em-list';
    shell.appendChild(list);
    const stop = el('button', 'em-stop', 'Stop');
    stop.type = 'button';
    stop.onclick = () => play(STOP);
    shell.appendChild(stop);
    root.appendChild(shell);
  }

  function open() {
    build();
    state.open = true;
    state.openedAt = Date.now();
    state.filter = '';
    const search = $('em-search');
    if (search) search.value = '';
    renderList();
    const root = $('emote-panel');
    root.classList.add('open');
    root.setAttribute('aria-hidden', 'false');
  }

  function closePanel() {
    if (!state.open) return;
    state.open = false;
    const root = $('emote-panel');
    if (root) {
      root.classList.remove('open');
      root.setAttribute('aria-hidden', 'true');
    }
    sendUiEvent('emote:close', {});
  }

  function close() { closePanel(); }

  function keyCode() {
    const binds = typeof window.getKeybinds === 'function' ? window.getKeybinds() : null;
    return binds && Object.prototype.hasOwnProperty.call(binds, 'emotes.open') ? binds['emotes.open'] : 62;
  }

  window.addEventListener('keydown', (event) => {
    if (!state.open || event.repeat || Date.now() - state.openedAt < OPEN_KEY_GUARD_MS) return;
    if (event.key === 'Escape') { closePanel(); return; }
    const t = event.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    const KB = window.OathboundKeybinds;
    if (KB && KB.scanCodeFromDomCode(event.code) === keyCode()) { event.preventDefault(); closePanel(); }
  });

  document.addEventListener('DOMContentLoaded', build);

  window.EmotePanel = { open, close: closePanel, isOpen: () => state.open };
  return { STOP, CATEGORIES };
});
