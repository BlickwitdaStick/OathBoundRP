'use strict';

/**
 * The item card of the menus shows no description for an item named in Daedric
 * letters (gamemode/spell-tomes-service.js, build-daedric-font.js).
 *
 * Adds to the start of ItemCard.itemInfo in SkyUI's itemcard.swf:
 *   if (aUpdateObj.name.charCodeAt(0) > 0xE000) aUpdateObj.description = '';
 *
 *   node tools/magic/build-tome-card.js [itemcard.swf]
 */

const fs = require('fs');
const path = require('path');
const { readSwf, writeSwf, FIRST } = require('./build-daedric-font');

const INIT_ACTION = 59;
const [IF, JUMP, PUSH, FUNCTION2, FUNCTION] = [0x9d, 0x99, 0x96, 0x8e, 0x9b];

const str = (s) => Buffer.concat([Buffer.from([0]), Buffer.from(`${s}\0`, 'latin1')]);
const reg = (n) => Buffer.from([4, n]);
const int = (n) => { const b = Buffer.alloc(5); b[0] = 7; b.writeInt32LE(n, 1); return b; };
const push = (...parts) => { const body = Buffer.concat(parts); const h = Buffer.alloc(3); h[0] = PUSH; h.writeUInt16LE(body.length, 1); return Buffer.concat([h, body]); };
const branch = (op, by) => { const b = Buffer.alloc(5); b[0] = op; b.writeUInt16LE(2, 1); b.writeInt16LE(by, 3); return b; };

function actions(b, start) {
  const out = [];
  for (let p = start; p < b.length;) {
    const op = b[p];
    const len = op < 0x80 ? 1 : 3 + b.readUInt16LE(p + 1);
    out.push({ at: p, op, end: p + len });
    p += len;
  }
  return out;
}

/** The function with one parameter of this name that follows a push of `property`. */
function findFunction(b, list, parameter) {
  const mark = Buffer.concat([Buffer.from([2]), Buffer.from(`${parameter}\0`, 'latin1')]);
  const found = list.filter((a) => a.op === FUNCTION2 && b.subarray(a.at, a.end).includes(mark));
  if (found.length !== 1) throw new Error(`expected one function taking ${parameter}, found ${found.length}`);
  return found[0];
}

/** Puts code at `at`, inside the functions around it. Null if it is there already. */
function insert(b, list, at, code) {
  if (b.subarray(at, at + code.length).equals(code)) return null;
  const out = Buffer.concat([b.subarray(0, at), code, b.subarray(at)]);
  // Functions and jumps around the new code reach further.
  for (const a of list) {
    const moved = a.at >= at ? code.length : 0;
    if ((a.op === FUNCTION2 || a.op === FUNCTION) && a.end <= at && a.end + b.readUInt16LE(a.end - 2) > at) {
      out.writeUInt16LE(b.readUInt16LE(a.end - 2) + code.length, a.end - 2);
    }
    if (a.op !== IF && a.op !== JUMP) continue;
    const by = b.readInt16LE(a.at + 3);
    const target = a.end + by;
    if (a.end <= at && target > at) out.writeInt16LE(by + code.length, a.at + 3 + moved);
    else if (a.end > at && target <= at) out.writeInt16LE(by - code.length, a.at + 3 + moved);
  }
  return out;
}

function patch(b) {
  const list = actions(b, 2);
  const at = findFunction(b, list, 'aUpdateObj').end;
  const clear = Buffer.concat([push(reg(2), str('description'), str('')), Buffer.from([0x4f])]);
  const code = Buffer.concat([
    push(int(0), int(1), reg(2), str('name')), Buffer.from([0x4e]),
    push(str('charCodeAt')), Buffer.from([0x52]),
    push(int(FIRST)), Buffer.from([0x67, 0x12]),
    branch(IF, clear.length), clear
  ]);
  return insert(b, list, at, code);
}

if (require.main === module) {
  const file = process.argv[2] || path.resolve(__dirname, '../../skymp/client-mods/Interface/skyui/itemcard.swf');
  const swf = readSwf(file);
  const tag = swf.tags.find((t) => t.type === INIT_ACTION && t.body.includes('Books_Description'));
  if (!tag) throw new Error('no item card in this file');
  const body = patch(tag.body);
  if (!body) { console.log('already done'); process.exit(0); }
  tag.body = body;
  fs.writeFileSync(file, writeSwf(swf));
  console.log(`${file}: no description for names in Daedric letters`);
}

module.exports = { patch, actions, insert, str, reg, int, push, branch, IF, JUMP };
