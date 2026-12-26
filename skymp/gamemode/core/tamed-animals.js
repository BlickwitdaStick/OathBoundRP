/**
 * core/tamed-animals.js — is this creature someone's animal?
 *
 * beast-tamer-service.js answers it (isTamed). Until that file exists, or when
 * it fails, nothing counts as tamed.
 */
'use strict';

const fs = require('fs');
const path = require('path');

let _isTamed = null;

function resolve() {
  if (_isTamed) return _isTamed;
  if (!fs.existsSync(path.join(__dirname, '..', 'beast-tamer-service.js'))) return null;
  try {
    const service = require('../beast-tamer-service');
    if (typeof service.isTamed === 'function') _isTamed = service.isTamed;
  } catch (err) {
    console.error('[tamed-animals] beast-tamer-service could not be loaded:', err.message);
    _isTamed = () => false;
  }
  return _isTamed;
}

function isTamed(refId) {
  const fn = resolve();
  if (!fn) return false;
  try { return Boolean(fn(refId >>> 0)); } catch { return false; }
}

/** Tests: another answer, or null for the real one. */
function setSource(fn) { _isTamed = typeof fn === 'function' ? fn : null; }

module.exports = { isTamed, setSource };
