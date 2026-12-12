/**
 * core/place-names.js
 *
 * A readable name for a saved position, for the character select screen:
 * "Sleeping Giant Inn, Riverwood", "Riverwood, Whiterun", "The Rift".
 *
 * The table is data/place-data.json, built from Skyrim.esm by
 * tools/places/build-place-data.js:
 *   - an interior cell has its own name;
 *   - an exterior position is looked up by worldspace and cell grid. A cell
 *     with no location of its own takes the hold of the nearest named cell
 *     (the wilds between villages), and the village too when it is next door;
 *   - anything else is named after its worldspace, or "Tamriel".
 */
'use strict';

const path = require('path');

const DATA_PATH = path.join(__dirname, '..', 'data', 'place-data.json');
const UNKNOWN = 'Tamriel';
/** How far (in cells) to look for a named cell around an unnamed one. */
const SEARCH_RADIUS = 6;

function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** "133c6:Skyrim.esm" / "0x133c6" -> { id: '133c6', plugin: 'skyrim.esm' | null } */
function parseDesc(desc) {
  const m = /^(?:0x)?([0-9a-f]{1,8})(?::(.+))?$/i.exec(String(desc || '').trim());
  if (!m) return null;
  return { id: parseInt(m[1], 16).toString(16), plugin: m[2] ? m[2].trim().toLowerCase() : null };
}

function createPlaceNames({ data = require(DATA_PATH) } = {}) {
  const cellSize = Number(data.cellSize) || 4096;

  function exteriorName(grid, x, y) {
    const gx = Math.floor(x / cellSize);
    const gy = Math.floor(y / cellSize);
    const exact = grid[`${gx},${gy}`];
    if (exact) return exact[0] ? `${exact[0]}, ${exact[1] || ''}`.replace(/, $/, '') : exact[1];
    let best = null;
    for (let r = 1; r <= SEARCH_RADIUS && !best; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const hit = grid[`${gx + dx},${gy + dy}`];
          if (!hit) continue;
          const d = dx * dx + dy * dy;
          if (!best || d < best.d) best = { hit, d, r };
        }
      }
    }
    if (!best) return null;
    const [place, hold] = best.hit;
    if (best.r === 1 && place) return hold ? `Near ${place}, ${hold}` : `Near ${place}`;
    return hold || null;
  }

  /**
   * @param {{cell_id?: string, pos_x?: number, pos_y?: number}|null} character a `characters` row
   * @returns {string}
   */
  function placeOf(character) {
    if (!character) return UNKNOWN;
    const desc = parseDesc(character.cell_id);
    if (!desc || (desc.plugin && desc.plugin !== 'skyrim.esm')) return UNKNOWN;
    const interior = data.interiors && data.interiors[desc.id];
    if (interior) return capitalize(interior);
    const grid = data.exteriors && data.exteriors[desc.id];
    const x = Number(character.pos_x);
    const y = Number(character.pos_y);
    if (grid && Number.isFinite(x) && Number.isFinite(y)) {
      const name = exteriorName(grid, x, y);
      if (name) return capitalize(name);
    }
    const world = data.worlds && data.worlds[desc.id];
    return world ? capitalize(world) : UNKNOWN;
  }

  /** The hold ("Whiterun Hold", "the Rift") a cell and position are in, or null. */
  function holdAt(cellDesc, x, y) {
    const desc = parseDesc(cellDesc);
    if (!desc || (desc.plugin && desc.plugin !== 'skyrim.esm')) return null;
    const inside = data.interiorHolds && data.interiorHolds[desc.id];
    if (inside) return inside;
    const grid = data.exteriors && data.exteriors[desc.id];
    if (!grid || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    const gx = Math.floor(x / cellSize);
    const gy = Math.floor(y / cellSize);
    for (let r = 0; r <= SEARCH_RADIUS; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const hit = grid[`${gx + dx},${gy + dy}`];
          if (hit && hit[1]) return hit[1];
        }
      }
    }
    return null;
  }

  return { placeOf, holdAt };
}

let _default = null;
/** Shared instance over data/place-data.json. */
function placeOf(character) {
  if (!_default) {
    try {
      _default = createPlaceNames();
    } catch (err) {
      console.error('[place-names] could not load data/place-data.json:', err.message);
      _default = { placeOf: () => UNKNOWN };
    }
  }
  return _default.placeOf(character);
}

/** Shared instance: the hold a cell and position are in, or null. */
function holdAt(cellDesc, x, y) {
  if (!_default) placeOf(null);
  return _default.holdAt ? _default.holdAt(cellDesc, x, y) : null;
}

module.exports = { createPlaceNames, placeOf, holdAt, parseDesc, UNKNOWN, DATA_PATH };
