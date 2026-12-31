'use strict';

/**
 * core/building-cells.js
 *
 * The buildings of every city and town (data/building-cells.json, made by
 * tools/places/build-building-cells.js): one entry per named interior cell
 * with its doors and containers.
 *
 * exterior/interior: [[side, other side, lock tier]...], other side null for
 * a door within one cell, tier -1 when the door stands unlocked in the plugins.
 * containers: [[ref, lock tier]...].
 */

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'building-cells.json');

let _buildings = null;
let _areas = null;

function all() {
  if (_buildings) return _buildings;
  try { _buildings = JSON.parse(fs.readFileSync(FILE, 'utf8')).buildings || []; } catch { _buildings = []; }
  return _buildings;
}

function of(orgId) {
  return all().filter((b) => b.org === orgId);
}

/** 'exterior' | 'interior' | null for a door's FormDesc. */
function doorArea(desc) {
  if (!_areas) {
    _areas = new Map();
    for (const b of all()) {
      for (const area of ['exterior', 'interior']) {
        for (const d of b[area]) for (const side of d.slice(0, 2)) if (side) _areas.set(side.toLowerCase(), area);
      }
    }
  }
  return _areas.get(String(desc).toLowerCase()) || null;
}

module.exports = { all, of, doorArea };
