'use strict';

/**
 * Patches for hosted files we edited: the player downloads the author's file
 * from Nexus and the launcher adds our changes (applyPatch in
 * apps/launcher/electron/nexus-mods.mjs reads this format).
 *
 * Steps, all numbers uint32 LE: 0 + offset + length copies from the original,
 * 1 + length + bytes adds ours. Deflated, base64.
 */

const zlib = require('zlib');

const BLOCK = 16;

function makePatch(original, edited) {
  // Where each block of the original starts; the first few places are enough.
  const places = new Map();
  for (let i = 0; i + BLOCK <= original.length; i += 4) {
    const key = original.toString('latin1', i, i + BLOCK);
    const at = places.get(key);
    if (!at) places.set(key, [i]);
    else if (at.length < 16) at.push(i);
  }

  const steps = [];
  const add = (from, to) => {
    if (to <= from) return;
    const head = Buffer.alloc(5);
    head[0] = 1;
    head.writeUInt32LE(to - from, 1);
    steps.push(head, edited.subarray(from, to));
  };
  let pending = 0;
  let pos = 0;
  let expected = 0; // where the original continues after the last copy
  while (pos + BLOCK <= edited.length) {
    let best = null;
    const key = edited.toString('latin1', pos, pos + BLOCK);
    for (const at of [expected + (pos - pending), ...(places.get(key) || [])]) {
      let length = 0;
      while (at + length < original.length && pos + length < edited.length && original[at + length] === edited[pos + length]) length++;
      if (length >= BLOCK && (!best || length > best.length)) best = { at, length };
    }
    if (!best) { pos++; continue; }
    while (pos > pending && best.at > 0 && original[best.at - 1] === edited[pos - 1]) { pos--; best.at--; best.length++; }
    add(pending, pos);
    const copy = Buffer.alloc(9);
    copy.writeUInt32LE(best.at, 1);
    copy.writeUInt32LE(best.length, 5);
    steps.push(copy);
    pos += best.length;
    pending = pos;
    expected = best.at + best.length;
  }
  add(pending, edited.length);
  return zlib.deflateRawSync(Buffer.concat(steps), { level: 9 }).toString('base64');
}

module.exports = { makePatch };
