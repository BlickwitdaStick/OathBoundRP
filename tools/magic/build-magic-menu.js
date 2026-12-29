'use strict';

/**
 * Pages of their own for Nature and Shamanism in SkyUI's magic menu. The game
 * only knows its five schools, so these spells sat under the ones their mod
 * filed them in.
 *
 * - magicmenu.swf: every time the list is filled, a spell of core/nature-magic.js
 *   or core/skaal-magic.js moves to its own page; the School column and the
 *   item card name the school.
 * - inventorylists.swf: the two pages after Restoration (that code runs from
 *   whichever of the two files the game loads first, so both have it).
 * - the category icons: a leaf and a paw.
 *
 *   node tools/magic/build-magic-menu.js <Interface of SkyUI without this> [Interface to write]
 */

const fs = require('fs');
const path = require('path');
const { readSwf, writeSwf } = require('./build-daedric-font');
const { actions, insert, str, reg, int, push, branch, IF } = require('./build-tome-card');

const GAMEMODE = path.resolve(__dirname, '../../skymp/gamemode/core');
const idsOf = (file) => require(path.join(GAMEMODE, file)).SPELLS.map((s) => s.localId);

const SCHOOLS = [
  { name: 'Nature', flag: 0x200, icon: 'mag_nature', ids: idsOf('nature-magic.js') },
  { name: 'Shamanism', flag: 0x400, icon: 'mag_shamanism', ids: idsOf('skaal-magic.js') }
];
/** The five schools of the game among the filter flags, and the favorites. */
const VANILLA_SCHOOLS = 62;
const FAVORITE = 1;
/** Favorites, All and the five schools come before the new pages. */
const PLACE = 7;

const [DO_INIT, SHAPE, SPRITE, PLACE2, SHOW, REMOVE2, LABEL, END] = [59, 2, 39, 26, 1, 28, 43, 0];

// ── Code ────────────────────────────────────────────────────────────────────

const op = (...codes) => Buffer.from(codes);
const [GET, SET, CALL, POP, AND, OR, ADD, NOT, LESS, OBJECT, GETVAR, RETURN] = [0x4e, 0x4f, 0x52, 0x17, 0x60, 0x61, 0x47, 0x12, 0x48, 0x43, 0x1c, 0x3e];
const EQUALS = 0x49;
const cat = (...parts) => Buffer.concat(parts);
const THIS = reg(1);
/** if (the value on the stack) { body } */
const when = (condition, body) => cat(condition, op(NOT), branch(IF, body.length), body);

/** r2 is the entry: { filterFlag, formId } */
function sortSpell() {
  const entry = reg(2);
  const school = ({ name, flag, ids }) => when(
    // -1 < ',id,id,'.indexOf(',' + (formId & 0xFFFFFF) + ',')
    cat(push(int(-1), str(','), entry, str('formId')), op(GET), push(int(0xffffff)), op(AND, ADD), push(str(',')), op(ADD),
      push(int(1), str(`,${ids.join(',')},`), str('indexOf')), op(CALL, LESS)),
    cat(push(entry, str('filterFlag'), entry, str('filterFlag')), op(GET), push(int(FAVORITE)), op(AND), push(int(flag)), op(OR, SET),
      push(entry, str('oathboundSchool'), str(name)), op(SET)));
  return when(cat(push(entry, str('filterFlag')), op(GET), push(int(VANILLA_SCHOOLS)), op(AND)), cat(...SCHOOLS.map(school)));
}

function nameSchool() {
  const entry = reg(2);
  return when(cat(push(entry, str('oathboundSchool')), op(GET)),
    cat(push(entry, str('infoSchoolName'), entry, str('oathboundSchool')), op(GET, SET)));
}

/** The card names the school; the bar below shows no level, the game has none for it. */
function nameOnCard() {
  const info = reg(2);
  const school = cat(push(int(0), THIS, str('inventoryLists')), op(GET), push(str('itemList')), op(GET), push(str('__get__selectedEntry')), op(CALL),
    push(str('oathboundSchool')), op(GET));
  return when(school, cat(
    push(info, str('magicSchoolName')), school, op(SET),
    push(THIS, str('itemCard')), op(GET), push(str('itemInfo'), info), op(SET),
    push(str('type'), str('skyui')), op(GETVAR), push(str('defines')), op(GET), push(str('Inventory')), op(GET), push(str('ICT_SPELL_DEFAULT')), op(GET),
    push(int(1)), op(OBJECT), push(int(1), THIS, str('bottomBar')), op(GET), push(str('updatePerItemInfo')), op(CALL, POP),
    push(Buffer.from([3])), op(RETURN)));
}

function addIcons() {
  return cat(push(...[...SCHOOLS].reverse().map((s) => str(s.icon)), int(0), int(PLACE), int(2 + SCHOOLS.length), THIS, str('_categoryListIconArt')), op(GET),
    push(str('splice')), op(CALL, POP));
}

/** Only for the magic menu: its icons are the ones with ours among them. */
function addPages() {
  const list = cat(push(THIS, str('categoryList')), op(GET));
  const page = ({ name, flag }) => cat(
    push(str('text'), str(name), str('flag'), int(flag), str('bDontHide'), int(0), str('savedItemIndex'), int(0), str('filterFlag'), int(0), int(5)), op(OBJECT));
  return when(
    cat(list, push(str('iconArt')), op(GET), push(int(PLACE)), op(GET), push(str(SCHOOLS[0].icon)), op(EQUALS)),
    cat(...[...SCHOOLS].reverse().map(page), push(int(0), int(PLACE), int(2 + SCHOOLS.length), int(0)), list,
      push(str('__get__entryList')), op(CALL), push(str('splice')), op(CALL, POP)));
}

// ── Finding the places ──────────────────────────────────────────────────────

/** Every action with the names it pushes, from the constant pool or as text. */
function read(b) {
  let pool = [];
  return actions(b, 2).map((a) => {
    const names = [];
    if (a.op === 0x88) pool = b.toString('latin1', a.at + 5, a.end).split('\0');
    if (a.op === 0x96) {
      for (let p = a.at + 3; p < a.end;) {
        const type = b[p++];
        if (type === 0) { const e = b.indexOf(0, p); names.push(b.toString('latin1', p, e)); p = e + 1; }
        else if (type === 8) names.push(pool[b[p++]]);
        else if (type === 9) { names.push(pool[b.readUInt16LE(p)]); p += 2; }
        else if (type === 1 || type === 7) p += 4;
        else if (type === 6) p += 8;
        else if (type === 4 || type === 5) p += 1;
      }
    }
    return { ...a, names };
  });
}

/** The actions of the method `name` of the class in this tag. */
function method(b, name) {
  const list = read(b);
  const i = list.findIndex((a, k) => a.op === 0x8e && k && list[k - 1].names.at(-1) === name);
  if (i < 0) throw new Error(`no ${name} here`);
  const end = list[i].end + b.readUInt16LE(list[i].end - 2);
  return list.filter((a) => a.at >= list[i].end && a.at < end);
}

const one = (found, what) => { if (found.length !== 1) throw new Error(`${what}: found ${found.length}`); return found[0]; };

function classTag(swf, name) {
  return one(swf.tags.filter((t) => {
    // The small ones only tie a symbol to its class.
    if (t.type !== DO_INIT || t.body.length < 500) return false;
    const pool = read(t.body).find((a) => a.op === 0x88);
    return pool && t.body.toString('latin1', pool.at + 5, pool.end).split('\0').slice(0, 14).includes(name)
      && read(t.body).slice(0, 14).some((a) => a.names.includes(name));
  }), name);
}

function put(tag, at, code) {
  const out = insert(tag.body, actions(tag.body, 2), at, code);
  if (!out) throw new Error('already done: start from the files without it');
  tag.body = out;
}

function patchPages(swf) {
  const tag = classTag(swf, 'InventoryLists');
  const body = method(tag.body, 'SetCategoriesList');
  // The end of `if (_bTabbed) {...}`, before the list is drawn.
  const tabbed = body.findIndex((a) => a.names.includes('_bTabbed'));
  const skip = body.slice(tabbed).find((a) => a.op === IF);
  put(tag, skip.end + tag.body.readInt16LE(skip.at + 3), addPages());
}

function patchMagicMenu(swf) {
  patchPages(swf);

  let tag = classTag(swf, 'MagicMenu');
  let body = method(tag.body, 'InitExtensions');
  // Before the list is given its icons; the push ahead of it holds the list on the stack.
  put(tag, body[body.findIndex((a) => a.names.includes('_categoryListIconArt'))].at, addIcons());

  tag = classTag(swf, 'ItemcardDataExtender');
  body = method(tag.body, 'processList');
  put(tag, body.find((a) => a.names.includes('skyui_itemDataProcessed')).at, sortSpell());

  tag = classTag(swf, 'MagicDataSetter');
  body = method(tag.body, 'processEntry');
  const name = body.findIndex((a) => a.names.includes('infoSchoolName'));
  put(tag, body.slice(name).find((a) => a.op === SET).end, nameSchool());

  tag = classTag(swf, 'ItemMenu');
  put(tag, method(tag.body, 'UpdateItemCardInfo')[0].at, nameOnCard());
}

// ── Icons ───────────────────────────────────────────────────────────────────

class Bits {
  constructor() { this.bits = []; }
  u(value, n) { for (let i = n - 1; i >= 0; i--) this.bits.push(Math.floor(value / 2 ** i) & 1); return this; }
  s(value, n) { return this.u(value < 0 ? value + 2 ** n : value, n); }
  bytes() { while (this.bits.length % 8) this.bits.push(0); return Buffer.from(Array.from({ length: this.bits.length / 8 }, (_, i) => parseInt(this.bits.slice(i * 8, i * 8 + 8).join(''), 2))); }
}
const N = 14;

/** Filled outlines in twips; points clockwise. */
function shape(id, outlines) {
  const all = outlines.flat();
  const [xs, ys] = [all.map((p) => p[0]), all.map((p) => p[1])];
  const rect = new Bits().u(N, 5).s(Math.min(...xs), N).s(Math.max(...xs), N).s(Math.min(...ys), N).s(Math.max(...ys), N).bytes();
  const e = new Bits().u(1, 4).u(0, 4);
  for (const points of outlines) {
    e.u(0, 1).u(0b00101, 5).u(N, 5).s(points[0][0], N).s(points[0][1], N).u(1, 1);
    points.forEach(([x, y], i) => {
      const [nx, ny] = points[(i + 1) % points.length];
      if (nx !== x || ny !== y) e.u(1, 1).u(1, 1).u(N - 2, 4).u(1, 1).s(nx - x, N).s(ny - y, N);
    });
  }
  e.u(0, 6);
  const head = Buffer.alloc(2);
  head.writeUInt16LE(id);
  return cat(head, rect, Buffer.from([1, 0, 0xe5, 0xe5, 0xe5, 0]), e.bytes());
}

const round = (points) => points.map(([x, y]) => [Math.round(x), Math.round(y)]);
const oval = (cx, cy, rx, ry, turn) => round(Array.from({ length: 20 }, (_, i) => {
  const [x, y] = [rx * Math.cos(i * Math.PI / 10), ry * Math.sin(i * Math.PI / 10)];
  return [cx + x * Math.cos(turn) - y * Math.sin(turn), cy + x * Math.sin(turn) + y * Math.cos(turn)];
}));

function leaf() {
  // Along the vein from the stem to the tip, and to each side of it.
  const at = (t, side) => [720 + 1230 * t + side * 0.707, 1890 - 1290 * t + side * 0.707];
  const wide = (t) => 560 * Math.sin(Math.PI * t ** 0.85) ** 0.75;
  const steps = Array.from({ length: 9 }, (_, i) => i / 8);
  const right = [...steps.map((t) => at(t, 32 * (1 - t))).reverse(), ...steps.slice(1, -1).map((t) => at(t, Math.max(40, wide(t))))];
  const left = [...steps.map((t) => at(t, -32 * (1 - t))), ...steps.slice(1, -1).map((t) => at(t, -Math.max(40, wide(t)))).reverse()];
  const stem = [[520, 2020], [690, 1850], [760, 1920], [590, 2090]];
  return [right, left, stem].map((p) => clockwise(round(p)));
}

const clockwise = (p) => (p.reduce((s, [x, y], i) => { const [a, b] = p[(i + 1) % p.length]; return s + x * b - a * y; }, 0) > 0 ? p : [...p].reverse());

const paw = () => [
  oval(640, 1130, 150, 230, -0.45), oval(1020, 800, 160, 260, -0.12), oval(1540, 800, 160, 260, 0.12), oval(1920, 1130, 150, 230, 0.45),
  round([[1280, 1180], [1480, 1250], [1640, 1450], [1830, 1660], [1840, 1880], [1690, 2010], [1480, 1980], [1280, 1930],
    [1080, 1980], [870, 2010], [720, 1880], [730, 1660], [920, 1450], [1080, 1250]])
];

function patchIcons(swf) {
  if (swf.tags.some((t) => t.type === LABEL && t.body.includes(SCHOOLS[0].icon))) throw new Error('already done: start from the files without it');
  let id = Math.max(...swf.tags.filter((t) => [SHAPE, 22, 32, SPRITE].includes(t.type)).map((t) => t.body.readUInt16LE(0)));
  const end = swf.tags.findIndex((t) => t.type === END);
  const frames = [leaf(), paw()].flatMap((outlines, i) => {
    const [s, m] = [++id, ++id];
    const depth = swf.tags.find((t) => t.type === REMOVE2).body;
    return [
      { type: REMOVE2, body: depth },
      { type: LABEL, body: Buffer.from(`${SCHOOLS[i].icon}\0`, 'latin1') },
      { type: SHAPE, body: shape(s, outlines) },
      { type: SPRITE, body: cat(Buffer.from([m, 0, 1, 0, 0x86, 0x06, 0x06, 1, 0, s, 0, 0, 0x40, 0, 0, 0])) },
      { type: PLACE2, body: cat(Buffer.from([0x06]), depth, Buffer.from([m, 0, 0])) },
      { type: SHOW, body: Buffer.alloc(0) }
    ];
  });
  swf.tags.splice(end, 0, ...frames);
  const count = swf.head.length - 2;
  swf.head = Buffer.from(swf.head);
  swf.head.writeUInt16LE(swf.head.readUInt16LE(count) + SCHOOLS.length, count);
}

const FILES = {
  'magicmenu.swf': patchMagicMenu,
  'skyui/inventorylists.swf': patchPages,
  'skyui/icons_category_psychosteve.swf': patchIcons
};

if (require.main === module) {
  const [from, to = path.resolve(__dirname, '../../skymp/client-mods/Interface')] = process.argv.slice(2);
  if (!from) throw new Error('which Interface folder?');
  for (const [file, patch] of Object.entries(FILES)) {
    const swf = readSwf(path.join(from, file));
    patch(swf);
    fs.mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    fs.writeFileSync(path.join(to, file), writeSwf(swf));
    console.log(path.join(to, file));
  }
}

module.exports = { FILES, SCHOOLS, method, classTag, read };
