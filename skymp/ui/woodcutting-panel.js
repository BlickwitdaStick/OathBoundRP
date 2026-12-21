/**
 * woodcutting-panel.js — the chopping block minigame
 *
 * A marker runs back and forth along the bar; Space or a click strikes. The
 * server drew the swings and grades each strike (core/woodcutting-rules.js);
 * this shows the same result at once and sends where the marker was.
 */

(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  /** Where the marker is after `ms`: 0 to 1 and back once per `period`. */
  function markerAt(ms, period) {
    const t = (ms % period) / period;
    return t < 0.5 ? t * 2 : 2 - t * 2;
  }

  function gradeOf(swing, pos) {
    if (pos >= swing.clean[0] && pos <= swing.clean[1]) return 'clean';
    if (pos >= swing.band[0] && pos <= swing.band[1]) return 'split';
    return 'miss';
  }

  if (typeof document === 'undefined') return { markerAt, gradeOf };

  const LABELS = { clean: 'Clean split', split: 'Split', miss: 'Missed' };
  const PAUSE_MS = 700;
  const RESULT_MS = 2200;
  const state = { open: false, swings: [], firewood: {}, index: 0, total: 0, startedAt: 0, running: false, timer: null };

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function build() {
    const root = $('woodcutting-panel');
    if (!root || $('wc-shell')) return;
    const shell = el('div', 'wc-shell');
    shell.id = 'wc-shell';
    const add = (parent, id, cls, text) => { const n = el('div', cls, text); n.id = id; parent.appendChild(n); return n; };
    const head = add(shell, 'wc-head', 'wc-head');
    add(head, 'wc-title', 'wc-title', 'Chopping wood');
    add(head, 'wc-count', 'wc-count', '');
    const bar = add(shell, 'wc-bar', 'wc-bar');
    add(bar, 'wc-band', 'wc-band');
    add(bar, 'wc-clean', 'wc-clean');
    add(bar, 'wc-marker', 'wc-marker');
    const foot = add(shell, 'wc-foot', 'wc-foot');
    add(foot, 'wc-result', 'wc-result', '');
    add(foot, 'wc-hint', 'wc-hint', 'Space or click to strike, Esc to stop');
    root.appendChild(shell);
  }

  const pct = (v) => (v * 100).toFixed(2) + '%';

  function place(id, range) {
    $(id).style.left = pct(range[0]);
    $(id).style.width = pct(range[1] - range[0]);
  }

  function showSwing() {
    const s = state.swings[state.index];
    if (!s) return;
    place('wc-band', s.band);
    place('wc-clean', s.clean);
    $('wc-count').textContent = 'Swing ' + (state.index + 1) + ' of ' + state.swings.length;
    state.startedAt = performance.now();
    state.running = true;
    requestAnimationFrame(frame);
  }

  function position() {
    return markerAt(performance.now() - state.startedAt, state.swings[state.index].period);
  }

  function frame() {
    if (!state.open || !state.running) return;
    $('wc-marker').style.left = pct(position());
    requestAnimationFrame(frame);
  }

  function result(grade, text) {
    const n = $('wc-result');
    n.className = 'wc-result ' + grade;
    n.textContent = text;
  }

  function strike() {
    if (!state.open || !state.running) return;
    const pos = position();
    state.running = false;
    $('wc-marker').style.left = pct(pos);
    const grade = gradeOf(state.swings[state.index], pos);
    const wood = state.firewood[grade] || 0;
    state.total += wood;
    result(grade, LABELS[grade] + (wood ? ' +' + wood : ''));
    sendUiEvent('woodcutting:strike', { swing: state.index, pos });
    state.index += 1;
    if (state.index < state.swings.length) state.timer = setTimeout(showSwing, PAUSE_MS);
  }

  function open(data) {
    if (!data || !Array.isArray(data.swings) || !data.swings.length) return;
    build();
    clearTimeout(state.timer);
    Object.assign(state, { open: true, swings: data.swings, firewood: data.firewood || {}, index: 0, total: 0 });
    result('', '');
    $('wc-hint').style.visibility = '';
    const root = $('woodcutting-panel');
    root.classList.add('open');
    root.setAttribute('aria-hidden', 'false');
    showSwing();
    sendUiEvent('woodcutting:shown', {});
  }

  function hide() {
    clearTimeout(state.timer);
    state.open = false;
    state.running = false;
    const root = $('woodcutting-panel');
    if (!root) return;
    root.classList.remove('open');
    root.setAttribute('aria-hidden', 'true');
  }

  /** The turn is over: the server says how much firewood was handed over. */
  function done(data) {
    if (!state.open) return;
    clearTimeout(state.timer);
    state.running = false;
    const count = Number(data && data.count) || 0;
    $('wc-count').textContent = '';
    $('wc-hint').style.visibility = 'hidden';
    result(count ? 'clean' : 'miss', count ? 'You chopped ' + count + ' Firewood' : 'No firewood this time');
    state.timer = setTimeout(hide, RESULT_MS);
  }

  function close() {
    if (!state.open) return;
    hide();
    sendUiEvent('woodcutting:close', {});
  }

  window.addEventListener('keydown', (event) => {
    if (!state.open || event.repeat) return;
    if (event.key === 'Escape') { close(); return; }
    if (event.code === 'Space') { event.preventDefault(); strike(); }
  });
  window.addEventListener('mousedown', (event) => { if (event.button === 0) strike(); });
  document.addEventListener('DOMContentLoaded', build);

  window.WoodcuttingPanel = { open, done, close, isOpen: () => state.open };
  return { markerAt, gradeOf };
});
