'use strict';

/**
 * core/form-names.js — the in-game name of an item or a spell, by form id.
 *
 * Built once in the background from the plugins (core/plugin-record-index.js);
 * until it is ready, and for forms with no name, nameOf gives null and callers
 * fall back to their own wording.
 */

const recordIndex = require('./plugin-record-index');

const TYPES = Object.freeze([...recordIndex.ITEM_TYPES, 'SPEL', 'FLOR', 'TREE', 'MGEF']);

let _names = null;
/** Forms the server names itself: id -> () => name */
const _own = new Map();

const setName = (formId, name) => { _own.set(Number(formId) >>> 0, name); };
const ownName = (formId) => { const f = _own.get(Number(formId) >>> 0); return f ? f() : null; };

let _started = false;
const isReady = () => Boolean(_names);

function start(opts = {}) {
  if (_started) return;
  _started = true;
  try {
    const index = recordIndex.createRecordIndex({ types: TYPES, label: 'item/spell name', ...opts });
    index.get().then((built) => {
      if (!built) return;
      const map = new Map();
      for (const e of built.entries) if (e.name) map.set(e.id >>> 0, e.name);
      _names = map;
    }).catch(() => {});
  } catch (err) {
    console.error('[form-names] names unavailable:', err.message);
  }
}

function nameOf(formId) {
  if (!_started) start();
  const id = Number(formId) >>> 0;
  if (_own.has(id)) return ownName(id);
  if (!id || !_names) return null;
  return _names.get(id) || null;
}

function _setForTest(entries) {
  _started = true;
  _names = entries ? new Map(Object.entries(entries).map(([k, v]) => [Number(k) >>> 0, v])) : null;
}

module.exports = { nameOf, setName, ownName, isReady, start, _setForTest };
