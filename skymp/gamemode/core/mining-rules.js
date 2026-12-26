/**
 * core/mining-rules.js — the mining minigame's rules
 *
 * The swings and their grades are the chopping block's
 * (core/woodcutting-rules.js): Prospecting widens the bands. A clean hit
 * breaks a whole piece of ore loose, a plain one half of it.
 */
'use strict';

const { SWINGS, makeSwings, grade } = require('./woodcutting-rules');

const PIECES = Object.freeze({ clean: 1, split: 0.5, miss: 0 });
/** A vein holds this many times what the plugin says; a single gem stays single. */
const VEIN_SIZE = 3;
/** The homestead quarries are endless in the game (1000); not here. */
const VEIN_MOST = 60;

const piecesFor = (grades) => Math.ceil(grades.reduce((n, g) => n + (PIECES[g] || 0), 0));

const veinHolds = (total) => (total <= 1 ? 1 : Math.min(VEIN_MOST, total * VEIN_SIZE));

/** Which entry of a leveled list a miner gets: better ones with more skill. */
function pickGem(entries, level, random = Math.random) {
  if (!entries.length) return null;
  const reach = 1 + Math.max(0, Number(level) || 0) / 3;
  const lowest = Math.min(...entries.map((e) => e.level));
  const open = entries.filter((e) => e.level <= Math.max(reach, lowest));
  return open[Math.min(open.length - 1, Math.floor(random() * open.length))];
}

module.exports = { SWINGS, PIECES, makeSwings, grade, piecesFor, veinHolds, pickGem };
