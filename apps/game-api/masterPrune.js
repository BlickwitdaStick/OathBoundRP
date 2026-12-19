'use strict';

/**
 * Drops the masters a plugin does not use.
 *
 * The Creation Kit writes every plugin loaded in the session as a master of
 * the active file. With the whole mod list loaded, a hold plugin saved with
 * 143 masters, among them plugins that load after it: the game will not start
 * with that. This keeps only the masters some FormID in the plugin points at
 * and renumbers every FormID to the shorter list.
 *
 * Only plugins made of record types this file knows field by field are
 * touched (cells, worldspaces, placed references and actors, landscape, form
 * lists): a FormID in an unknown field would be left pointing at the wrong
 * master. Anything else is reported as unsupported and left as it is.
 * After renumbering, the result is read back and compared with the input:
 * every FormID must resolve to the same plugin and id, and every other byte
 * must be the same, or nothing is returned.
 */

const zlib = require('zlib');
const { parseHeader, withMasters } = require('./pluginGuard');

const COMPRESSED = 0x40000;
const ALL = 'all';
const FIRST = [0];

// Fields per record type: ALL = every dword is a FormID, FIRST/[offsets] =
// those dwords, 'pairs' = first dword of every 8 bytes, 'vmad' = script data,
// 'topic' = patrol topic (a FormID after its type only when the type is 0),
// null = no FormID. A field not listed makes the plugin unsupported.
const REF = {
  EDID: null, NAME: ALL, DATA: null, XSCL: null, XPRM: null, XRDS: null, XLIG: null, XRGD: null,
  XRGB: null, XMRK: null, FNAM: null, FULL: null, TNAM: null, XCNT: null, XHTW: null, XCVL: null,
  XACT: null, XWCN: null, XWCU: null, XIS2: null, XFVC: null, XHLT: null, XCHG: null, XOCP: null,
  XSAD: null, XLOD: null, XMBO: null, XPDD: null, XATP: null, XRMR: null, XWEM: null, XLKT: null,
  XPPA: null, XPRD: null, XNAM: null, XIBS: null, XMBP: null, XLTW: ALL, XRNK: null, XHOR: ALL,
  XLRL: ALL, XOWN: ALL, XLRT: ALL, XLKR: ALL, XESP: FIRST, XEZN: ALL, XLCN: ALL, XTEL: FIRST,
  XNDP: FIRST, XLIB: ALL, XMBR: ALL, XPWR: FIRST, XAPR: 'pairs', XLRM: ALL, XEMI: ALL, XCVR: ALL,
  XCZR: ALL, XCZC: ALL, XSPC: ALL, XPOD: ALL, XCAS: ALL, INAM: ALL, XHTW2: null, XAPD: null,
  XTRI: null, XCZA: null, XALP: null, ONAM: null, XLCM: null, XLOC: [4], VMAD: 'vmad',
  PDTO: 'topic'
};
const SPEC = {
  CELL: {
    EDID: null, FULL: null, DATA: null, XCLC: null, XCLL: null, TVDT: null, MHDT: null, LNAM: null,
    XCLW: null, XNAM: null, XWCS: null, XWCU: null, XWCN: null, XRNK: null, XWEM: null,
    LTMP: ALL, XCLR: ALL, XLCN: ALL, XCWT: ALL, XOWN: ALL, XILL: ALL, XCCM: ALL, XCAS: ALL,
    XEZN: ALL, XCMO: ALL, XCIM: ALL
  },
  WRLD: {
    EDID: null, FULL: null, DATA: null, DNAM: null, MHDT: null, MNAM: null, NAM0: null, NAM9: null,
    NAMA: null, ONAM: null, PNAM: null, TNAM: null, UNAM: null, NAM4: null, RNAM: null, OFST: null,
    ICON: null, MICO: null, XWEM: null, CLSZ: null, MODL: null, MODT: null,
    CNAM: ALL, NAM2: ALL, NAM3: ALL, ZNAM: ALL, XLCN: ALL, WNAM: ALL, INAM: ALL
  },
  // Activators made in the CK (levers and the like). MODS and DEST hold FormIDs
  // in nested layouts and are left out, so such an activator stays unsupported.
  ACTI: {
    EDID: null, VMAD: 'vmad', OBND: null, FULL: null, MODL: null, MODT: null, KSIZ: null, KWDA: ALL,
    PNAM: null, FNAM: null, RNAM: null, SNAM: ALL, VNAM: ALL, WNAM: ALL, KNAM: ALL
  },
  REFR: REF,
  ACHR: REF,
  PHZD: REF,
  LAND: { DATA: null, VNML: null, VHGT: null, VCLR: null, VTXT: null, BTXT: FIRST, ATXT: FIRST },
  FLST: { EDID: null, LNAM: ALL }
};
const FORMID_GROUPS = new Set([1, 6, 7, 8, 9, 10]);

class Unsupported extends Error {}

/** Fields of a record body, with XXXX (big field length) handled. */
function* fields(d) {
  let p = 0;
  let big = null;
  while (p + 6 <= d.length) {
    const type = d.toString('latin1', p, p + 4);
    let len = d.readUInt16LE(p + 4);
    const at = p + 6;
    if (type === 'XXXX') { big = d.readUInt32LE(at); p = at + len; continue; }
    if (big !== null) { len = big; big = null; }
    yield { type, at, len };
    p = at + len;
  }
}

function vmadOffsets(d, start, len, out) {
  const end = start + len;
  const version = d.readInt16LE(start);
  const objFormat = d.readInt16LE(start + 2);
  let q = start + 4;
  const wstr = () => { q += 2 + d.readUInt16LE(q); };
  const obj = () => { out.push(objFormat === 2 ? q + 4 : q); q += 8; };
  const scripts = d.readUInt16LE(q); q += 2;
  for (let s = 0; s < scripts; s++) {
    wstr(); if (version >= 4) q += 1;
    const props = d.readUInt16LE(q); q += 2;
    for (let k = 0; k < props; k++) {
      wstr();
      const type = d.readUInt8(q); q += 1; if (version >= 4) q += 1;
      switch (type) {
        case 1: obj(); break;
        case 2: wstr(); break;
        case 3: case 4: q += 4; break;
        case 5: q += 1; break;
        case 11: { const n = d.readUInt32LE(q); q += 4; for (let i = 0; i < n; i++) obj(); break; }
        case 12: { const n = d.readUInt32LE(q); q += 4; for (let i = 0; i < n; i++) wstr(); break; }
        case 13: case 14: { const n = d.readUInt32LE(q); q += 4 + 4 * n; break; }
        case 15: { const n = d.readUInt32LE(q); q += 4 + n; break; }
        default: throw new Unsupported(`script property type ${type}`);
      }
    }
  }
  if (q !== end) throw new Unsupported('script data with fragments');
}

/** Offsets (in the record body) of every FormID. */
function formIdOffsets(type, d) {
  const spec = SPEC[type];
  if (!spec) throw new Unsupported(`${type} records`);
  const out = [];
  for (const f of fields(d)) {
    if (!(f.type in spec)) throw new Unsupported(`${type}.${f.type}`);
    const s = spec[f.type];
    if (s === ALL) for (let k = 0; k + 4 <= f.len; k += 4) out.push(f.at + k);
    else if (s === 'pairs') for (let k = 0; k + 8 <= f.len; k += 8) out.push(f.at + k);
    else if (s === 'vmad') vmadOffsets(d, f.at, f.len, out);
    else if (s === 'topic') { if (f.len >= 8 && d.readUInt32LE(f.at) === 0) out.push(f.at + 4); }
    else if (Array.isArray(s)) for (const k of s) if (k + 4 <= f.len) out.push(f.at + k);
  }
  return out;
}

function walk(buf, fn) {
  (function go(off, end) {
    while (off < end) {
      const type = buf.toString('latin1', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      if (type === 'GRUP') {
        fn({ group: true, off, size, groupType: buf.readUInt32LE(off + 12) });
        go(off + 24, off + size);
        off += size;
        continue;
      }
      fn({ group: false, type, off, size });
      off += 24 + size;
    }
  })(0, buf.length);
}

function body(buf, off, size) {
  const flags = buf.readUInt32LE(off + 8);
  const raw = Buffer.from(buf.subarray(off + 24, off + 24 + size));
  return { flags, d: (flags & COMPRESSED) ? zlib.inflateSync(raw.subarray(4)) : raw };
}

/** Every FormID as plugin:id and every other byte, in file order. */
function canonical(buf) {
  const masters = parseHeader(buf).masters;
  const name = (v) => (v === 0 ? '0' : `${(v >>> 24) === masters.length ? 'SELF' : masters[v >>> 24] || `?${v >>> 24}`}:${(v & 0xffffff).toString(16)}`);
  const out = [];
  walk(buf, (r) => {
    if (r.group) {
      const label = buf.readUInt32LE(r.off + 8);
      out.push(`G${r.groupType} ${FORMID_GROUPS.has(r.groupType) ? name(label) : label} ${buf.subarray(r.off + 12, r.off + 24).toString('hex')}`);
      return;
    }
    if (r.type === 'TES4') return;
    const { flags, d } = body(buf, r.off, r.size);
    const masked = Buffer.from(d);
    const ids = formIdOffsets(r.type, d).map((o) => { const v = d.readUInt32LE(o); masked.writeUInt32LE(0, o); return name(v); });
    out.push([r.type, name(buf.readUInt32LE(r.off + 12)), flags, buf.subarray(r.off + 16, r.off + 24).toString('hex'), ids.join(','), masked.toString('hex')].join(' '));
  });
  return out;
}

/**
 * @returns {{changed:boolean, buf:Buffer, before:number, after:number, unsupported?:string}}
 */
function pruneMasters(buf) {
  const masters = parseHeader(buf).masters;
  const own = masters.length;
  const used = new Set();
  const use = (v) => { if (v) used.add(v >>> 24); };
  try {
    walk(buf, (r) => {
      if (r.group) { if (FORMID_GROUPS.has(r.groupType)) use(buf.readUInt32LE(r.off + 8)); return; }
      if (r.type === 'TES4') return;
      use(buf.readUInt32LE(r.off + 12));
      const { d } = body(buf, r.off, r.size);
      for (const o of formIdOffsets(r.type, d)) use(d.readUInt32LE(o));
    });
  } catch (err) {
    if (err instanceof Unsupported) return { changed: false, buf, before: own, after: own, unsupported: err.message };
    throw err;
  }
  for (const i of used) if (i > own) return { changed: false, buf, before: own, after: own, unsupported: `a FormID numbered past the master list (index ${i.toString(16)})` };
  const keep = masters.filter((m, i) => used.has(i));
  if (keep.length === own) return { changed: false, buf, before: own, after: own };

  const remap = new Map();
  masters.forEach((m, i) => { if (used.has(i)) remap.set(i, keep.indexOf(m)); });
  remap.set(own, keep.length);
  const fix = (v) => (v ? ((remap.get(v >>> 24) << 24) | (v & 0xffffff)) >>> 0 : v);

  const build = (off, end) => {
    const out = [];
    while (off < end) {
      const type = buf.toString('latin1', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      if (type === 'GRUP') {
        const head = Buffer.from(buf.subarray(off, off + 24));
        if (FORMID_GROUPS.has(head.readUInt32LE(12))) head.writeUInt32LE(fix(head.readUInt32LE(8)), 8);
        const inner = build(off + 24, off + size);
        head.writeUInt32LE(24 + inner.length, 4);
        out.push(head, inner);
        off += size;
        continue;
      }
      if (type === 'TES4') { out.push(withMasters(buf.subarray(off, off + 24 + size), keep)); off += 24 + size; continue; }
      const head = Buffer.from(buf.subarray(off, off + 24));
      head.writeUInt32LE(fix(head.readUInt32LE(12)), 12);
      const { flags, d } = body(buf, off, size);
      for (const o of formIdOffsets(type, d)) d.writeUInt32LE(fix(d.readUInt32LE(o)), o);
      let data = d;
      if (flags & COMPRESSED) { const n = Buffer.alloc(4); n.writeUInt32LE(d.length, 0); data = Buffer.concat([n, zlib.deflateSync(d)]); }
      head.writeUInt32LE(data.length, 4);
      out.push(head, data);
      off += 24 + size;
    }
    return Buffer.concat(out);
  };
  const out = build(0, buf.length);
  const a = canonical(buf);
  const b = canonical(out);
  if (a.length !== b.length || a.some((x, i) => x !== b[i])) throw new Error('master prune changed what the plugin says; nothing written');
  return { changed: true, buf: out, before: own, after: keep.length };
}

module.exports = { pruneMasters, canonical, formIdOffsets };
