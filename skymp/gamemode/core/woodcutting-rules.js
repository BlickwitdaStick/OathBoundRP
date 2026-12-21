/**
 * core/woodcutting-rules.js — the chopping block minigame's rules
 *
 * One turn at the block is SWINGS swings. For each, a marker runs back and
 * forth along a bar (0 to 1) and the player strikes: in the middle band the
 * log splits clean, in the band around it it splits, outside it the axe
 * glances off. Every swing the marker is faster. Carpentry widens the bands.
 *
 * The server draws the swings and grades the strikes; ui/woodcutting-panel.js
 * only shows them.
 */
'use strict';

const SWINGS = 5;
const FIREWOOD = Object.freeze({ clean: 2, split: 1, miss: 0 });
/** Time the marker takes to run across the bar and back, first swing and last. */
const SLOWEST_MS = 1900;
const FASTEST_MS = 1150;
/** Width of the whole band at Carpentry 0 and 99, and the clean part of it. */
const BAND_MIN = 0.24;
const BAND_MAX = 0.4;
const CLEAN_SHARE = 0.32;
const EDGE = 0.08;

const round = (v) => Math.round(v * 1000) / 1000;

function makeSwings(level = 0, random = Math.random) {
  const skill = Math.max(0, Math.min(99, Number(level) || 0)) / 99;
  const width = BAND_MIN + (BAND_MAX - BAND_MIN) * skill;
  const out = [];
  for (let i = 0; i < SWINGS; i++) {
    const from = EDGE + random() * (1 - 2 * EDGE - width);
    const mid = from + width / 2;
    const half = (width * CLEAN_SHARE) / 2;
    out.push({
      period: Math.round(SLOWEST_MS - ((SLOWEST_MS - FASTEST_MS) * i) / (SWINGS - 1)),
      band: [round(from), round(from + width)],
      clean: [round(mid - half), round(mid + half)]
    });
  }
  return out;
}

/** 'clean', 'split' or 'miss' for a strike at `pos` (0 to 1). */
function grade(swing, pos) {
  if (typeof pos !== 'number' || !(pos >= 0 && pos <= 1)) return 'miss';
  if (pos >= swing.clean[0] && pos <= swing.clean[1]) return 'clean';
  if (pos >= swing.band[0] && pos <= swing.band[1]) return 'split';
  return 'miss';
}

const firewoodFor = (grades) => grades.reduce((n, g) => n + (FIREWOOD[g] || 0), 0);

module.exports = { SWINGS, FIREWOOD, makeSwings, grade, firewoodFor };
