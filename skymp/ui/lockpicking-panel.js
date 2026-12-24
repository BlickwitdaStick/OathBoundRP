/**
 * lockpicking-panel.js — picking a lock
 *
 * The mouse (or A and D, or the arrow keys) moves the pick along its half
 * circle; a click or Space turns the lock. The server knows where the right
 * spot is (core/lockpicking-rules.js) and answers how far the lock turned.
 */

(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  /** Mouse travel, in pixels, from one end of the half circle to the other. */
  const SWEEP_PX = 700;
  const KEY_STEP = 0.01;
  const clamp = (v) => Math.max(0, Math.min(1, v));

  /** 0 points left, 0.5 up, 1 right. */
  const angleOf = (pos) => -90 + clamp(pos) * 180;

  function resultOf(data) {
    if (data.broke) return { kind: 'bad', text: 'The lockpick breaks' };
    if (data.turn >= 0.75) return { kind: 'near', text: 'It almost turns' };
    if (data.turn >= 0.5) return { kind: 'near', text: 'It turns halfway' };
    if (data.turn > 0) return { kind: 'near', text: 'It gives a little' };
    return { kind: 'bad', text: 'It does not move' };
  }

  if (typeof document === 'undefined') return { angleOf, resultOf };

  const BACK_MS = 260;
  /** No answer from the server for this long: the player may turn again. */
  const ANSWER_MS = 1500;
  const RESULT_MS = 1100;
  const state = { open: false, pos: 0.5, waiting: false, mouseX: null, timer: null, backTimer: null };

  const $ = (id) => document.getElementById(id);

  function build() {
    const root = $('lockpicking-panel');
    if (!root || root.firstChild) return;
    root.innerHTML =
      '<div class="lp-shell">' +
        '<div class="lp-head"><div class="lp-title" id="lp-title"></div><div class="lp-picks" id="lp-picks"></div></div>' +
        '<svg viewBox="0 0 380 190" aria-hidden="true">' +
          '<path class="lp-arc" d="M 60 160 A 130 130 0 0 1 320 160"/>' +
          '<circle class="lp-plate" cx="190" cy="160" r="26" />' +
          '<g class="lp-core-group" id="lp-core"><circle class="lp-core" cx="190" cy="160" r="19"/>' +
          '<path class="lp-hole" d="M186 158 a5 5 0 1 1 8 0 l3 12 h-14 z"/></g>' +
          '<g class="lp-pick-group"><g id="lp-pick"><path class="lp-pick" d="M190 154 V36"/></g></g>' +
        '</svg>' +
        '<div class="lp-result" id="lp-result"></div>' +
        '<div class="lp-hint">Move the mouse or A and D, click to turn, Esc to stop</div>' +
      '</div>';
  }

  function draw() {
    $('lp-pick').setAttribute('transform', 'rotate(' + angleOf(state.pos).toFixed(2) + ' 190 160)');
  }

  function turnCore(turn) {
    const g = $('lp-core');
    g.style.transformOrigin = '190px 160px';
    g.style.transform = 'rotate(' + Math.round(turn * 90) + 'deg)';
  }

  function result(kind, text) {
    $('lp-result').className = 'lp-result ' + kind;
    $('lp-result').textContent = text;
  }

  function picks(n) {
    $('lp-picks').textContent = n + (n === 1 ? ' lockpick' : ' lockpicks');
  }

  function move(delta) {
    if (state.waiting) return;
    state.pos = clamp(state.pos + delta);
    draw();
  }

  function settle() {
    clearTimeout(state.backTimer);
    state.waiting = false;
    turnCore(0);
    $('lockpicking-panel').classList.remove('shake', 'broken');
  }

  function turn() {
    if (!state.open || state.waiting) return;
    state.waiting = true;
    clearTimeout(state.backTimer);
    state.backTimer = setTimeout(settle, ANSWER_MS);
    sendUiEvent('lockpicking:turn', { pos: state.pos });
  }

  function open(data) {
    build();
    clearTimeout(state.timer);
    Object.assign(state, { open: true, pos: 0.5, mouseX: null });
    settle();
    $('lp-title').textContent = (data && data.lock ? data.lock + ' lock' : 'Lock');
    picks(Number(data && data.picks) || 0);
    result('', '');
    draw();
    const root = $('lockpicking-panel');
    root.classList.add('open');
    root.setAttribute('aria-hidden', 'false');
    sendUiEvent('lockpicking:shown', {});
  }

  function turned(data) {
    if (!state.open || !data) return;
    const r = resultOf(data);
    result(r.kind, r.text);
    picks(Number(data.picks) || 0);
    turnCore(data.turn);
    const root = $('lockpicking-panel');
    root.classList.add('shake');
    root.classList.toggle('broken', Boolean(data.broke));
    clearTimeout(state.backTimer);
    // Longer than the server's pause between turns.
    state.backTimer = setTimeout(settle, data.broke ? BACK_MS * 3 : BACK_MS + 200);
  }

  function hide() {
    clearTimeout(state.timer);
    clearTimeout(state.backTimer);
    state.open = false;
    const root = $('lockpicking-panel');
    if (!root) return;
    root.classList.remove('open', 'shake', 'broken');
    root.setAttribute('aria-hidden', 'true');
  }

  function done(data) {
    if (!state.open) return;
    if (!data || !data.opened) { hide(); return; }
    clearTimeout(state.backTimer);
    state.open = false;
    turnCore(1);
    result('good', 'The lock opens');
    state.timer = setTimeout(hide, RESULT_MS);
  }

  function close() {
    if (!state.open) return;
    hide();
    sendUiEvent('lockpicking:close', {});
  }

  window.addEventListener('keydown', (event) => {
    if (!state.open) return;
    if (event.key === 'Escape') { close(); return; }
    if (event.code === 'Space') { event.preventDefault(); if (!event.repeat) turn(); return; }
    if (event.code === 'KeyA' || event.code === 'ArrowLeft') move(-KEY_STEP);
    if (event.code === 'KeyD' || event.code === 'ArrowRight') move(KEY_STEP);
  });
  window.addEventListener('mousemove', (event) => {
    if (!state.open) return;
    if (state.mouseX !== null) move((event.clientX - state.mouseX) / SWEEP_PX);
    state.mouseX = event.clientX;
  });
  window.addEventListener('mousedown', (event) => { if (event.button === 0) turn(); });
  // Esc and F6 take the keyboard away before the panel sees the key.
  window.addEventListener('skymp5-client:browserUnfocused', close);
  document.addEventListener('DOMContentLoaded', build);

  window.LockpickingPanel = { open, turned, done, close, isOpen: () => state.open };
  return { angleOf, resultOf };
});
