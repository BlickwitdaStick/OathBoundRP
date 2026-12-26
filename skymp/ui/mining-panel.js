/**
 * mining-panel.js — the mining minigame
 *
 * A marker runs back and forth along the bar; Space or a click strikes. The
 * server drew the swings and grades each strike (core/mining-rules.js);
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

  const LABELS = { clean: 'Clean hit', split: 'Hit', miss: 'Missed' };
  const PAUSE_MS = 700;
  const RESULT_MS = 2200;
  const state = { open: false, swings: [], index: 0, startedAt: 0, running: false, timer: null };

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function build() {
    const root = $('mining-panel');
    if (!root || $('mn-shell')) return;
    const shell = el('div', 'mn-shell');
    shell.id = 'mn-shell';
    const add = (parent, id, cls, text) => { const n = el('div', cls, text); n.id = id; parent.appendChild(n); return n; };
    const head = add(shell, 'mn-head', 'mn-head');
    add(head, 'mn-title', 'mn-title', 'Mining');
    add(head, 'mn-count', 'mn-count', '');
    const bar = add(shell, 'mn-bar', 'mn-bar');
    add(bar, 'mn-band', 'mn-band');
    add(bar, 'mn-clean', 'mn-clean');
    add(bar, 'mn-marker', 'mn-marker');
    const foot = add(shell, 'mn-foot', 'mn-foot');
    add(foot, 'mn-result', 'mn-result', '');
    add(foot, 'mn-hint', 'mn-hint', 'Space or click to strike, Esc to stop');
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
    place('mn-band', s.band);
    place('mn-clean', s.clean);
    $('mn-count').textContent = 'Swing ' + (state.index + 1) + ' of ' + state.swings.length;
    state.startedAt = performance.now();
    state.running = true;
    requestAnimationFrame(frame);
  }

  function position() {
    return markerAt(performance.now() - state.startedAt, state.swings[state.index].period);
  }

  function frame() {
    if (!state.open || !state.running) return;
    $('mn-marker').style.left = pct(position());
    requestAnimationFrame(frame);
  }

  function result(grade, text) {
    const n = $('mn-result');
    n.className = 'mn-result ' + grade;
    n.textContent = text;
  }

  function strike() {
    if (!state.open || !state.running) return;
    const pos = position();
    state.running = false;
    $('mn-marker').style.left = pct(pos);
    const grade = gradeOf(state.swings[state.index], pos);
    result(grade, LABELS[grade]);
    sendUiEvent('mining:strike', { swing: state.index, pos });
    state.index += 1;
    if (state.index < state.swings.length) state.timer = setTimeout(showSwing, PAUSE_MS);
  }

  function open(data) {
    if (!data || !Array.isArray(data.swings) || !data.swings.length) return;
    build();
    clearTimeout(state.timer);
    Object.assign(state, { open: true, swings: data.swings, index: 0 });
    result('', '');
    $('mn-title').textContent = data.title || 'Mining';
    $('mn-hint').style.visibility = '';
    const root = $('mining-panel');
    root.classList.add('open');
    root.setAttribute('aria-hidden', 'false');
    showSwing();
    sendUiEvent('mining:shown', {});
  }

  function hide() {
    clearTimeout(state.timer);
    state.open = false;
    state.running = false;
    const root = $('mining-panel');
    if (!root) return;
    root.classList.remove('open');
    root.setAttribute('aria-hidden', 'true');
  }

  /** The turn is over: the server says how much ore was handed over. */
  function done(data) {
    if (!state.open) return;
    clearTimeout(state.timer);
    state.running = false;
    const count = Number(data && data.count) || 0;
    $('mn-count').textContent = '';
    $('mn-hint').style.visibility = 'hidden';
    result(count ? 'clean' : 'miss', count ? 'You mined ' + count + ' ' + (data.name || 'ore') : 'Nothing breaks loose');
    state.timer = setTimeout(hide, RESULT_MS);
  }

  function close() {
    if (!state.open) return;
    hide();
    sendUiEvent('mining:close', {});
  }

  window.addEventListener('keydown', (event) => {
    if (!state.open || event.repeat) return;
    if (event.key === 'Escape') { close(); return; }
    if (event.code === 'Space') { event.preventDefault(); strike(); }
  });
  window.addEventListener('mousedown', (event) => { if (event.button === 0) strike(); });
  document.addEventListener('DOMContentLoaded', build);

  window.MiningPanel = { open, done, close, isOpen: () => state.open };
  return { markerAt, gradeOf };
});
