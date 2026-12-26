/**
 * Refits a cow-shaped body to the horse's skeleton, so the game's own riding
 * (saddle bone, mount and rider animations, gaits) works on it.
 *
 * The two skeletons have the same bones under other names. Each vertex is put
 * where the animal's own skeleton holds it at rest, then moved with the bones
 * it hangs on: the trunk keeps its shape and is sized so hips and shoulders
 * meet the horse's, each leg bone is turned and stretched onto the horse's,
 * the neck follows the horse's neck part of the way. The back ends up at the
 * height the rider sits.
 */
'use strict';

const N = require('./nif');

const LEG = (side, front) => (front
  ? [['Scapula'], ['Humerus'], ['Radius'], ['Metacarpus'], ['PhalangesManus'], ['FrontHoof']].map(([b]) => [`${side}_${b}`, side === 'L' ? `HorseL${b}` : `HorseFrontRLeg${b}`])
  : ['Femur', 'Tibia', 'LargeCannon', 'PhalanxPrima', 'RearHoof'].map((b) => [`${side}${b}`, `Horse${side}${b}`]));

const TRUNK = { Pelvis: 'HorsePelvis', SPINE1: 'HorseSpine1', SPINE2: 'HorseSpine2', Spine3: 'HorseSpine3', Spine4: 'HorseSpine4', Ribcage: 'HorseRibcage', RibcageBone01: 'HorseRibcage', PelvisSackBone01: 'HorsePelvis' };
const NECK = [['Neck1', 'HorseNeck1'], ['Neck2', 'HorseNeck2'], ['Neck3', 'HorseNeck3'], ['Scull', 'HorseScull']];
const HEAD = { Scull: 'HorseScull', Jaw: 'HorseJaw', 'Scull_[Rmuzzel]': 'HorseR_UpperLip', 'Scull_[Lmuzzel]': 'HorseL_UpperLip', 'Scull_[Rear]': 'HorseREar', 'Scull_[Lear]': 'HorseLEar' };
const TAIL = [['Tail1', 'HorseTail1'], ['Tail2', 'HorseTail2'], ['Tail3', 'HorseTail3'], ['Tail4', 'HorseTail4']];

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mulS = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.sqrt(dot(a, a));
const norm = (a) => mulS(a, 1 / (len(a) || 1));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Rotation matrix taking direction a to direction b, or part of the way. */
function turn(a, b, part = 1) {
  const u = norm(a); const v = norm(b);
  const axis = cross(u, v); const s = len(axis);
  if (s < 1e-6) return N.IDENTITY.r;
  const [x, y, z] = mulS(axis, 1 / s);
  const angle = Math.atan2(s, dot(u, v)) * part;
  const c = Math.cos(angle); const q = Math.sin(angle); const t = 1 - c;
  return [t * x * x + c, t * x * y - q * z, t * x * z + q * y, t * x * y + q * z, t * y * y + c, t * y * z - q * x, t * x * z - q * y, t * y * z + q * x, t * z * z + c];
}

/** Height of the back over the saddle: the top of the body near the middle line. */
function backHeight(points, y) {
  const near = points.filter((p) => Math.abs(p[0]) < 7 && Math.abs(p[1] - y) < 9);
  return Math.max(...near.map((p) => p[2]));
}

function buildMaps(animal, horse, trunkPoints, { neck, backZ, saddleY }) {
  const c = (n) => animal.get(n).world.t;
  const h = (n) => horse.get(n).world.t;
  const mid = (get, a, b) => (get(a)[1] + get(b)[1]) / 2;
  const cHip = mid(c, 'LFemur', 'RFemur'); const cSh = mid(c, 'L_Humerus', 'R_Humerus');
  const hHip = mid(h, 'HorseLFemur', 'HorseRFemur'); const hSh = mid(h, 'HorseLHumerus', 'HorseFrontRLegHumerus');
  const k = (hSh - hHip) / (cSh - cHip);
  const cSaddleY = cHip + (saddleY - hHip) / k;
  const top = backHeight(trunkPoints, cSaddleY);
  const trunk = { r: N.IDENTITY.r, f: (p) => [p[0] * k, hHip + (p[1] - cHip) * k, backZ + (p[2] - top) * k] };

  const maps = new Map();
  for (const [from, to] of Object.entries(TRUNK)) maps.set(from, { ...trunk, to });
  for (const side of ['L', 'R']) {
    for (const front of [false, true]) {
      const chain = LEG(side, front);
      chain.forEach(([from, to], i) => {
        if (from.endsWith('Scapula')) { maps.set(from, { ...trunk, to }); return; }
        const ca = c(from); const ha = h(to);
        const next = chain[i + 1];
        if (!next) { // the hoof keeps standing flat on the ground
          const kz = ha[2] / ca[2];
          maps.set(from, { to, r: N.IDENTITY.r, f: (p) => [ha[0] + (p[0] - ca[0]) * k, ha[1] + (p[1] - ca[1]) * k, ha[2] + (p[2] - ca[2]) * kz] });
          return;
        }
        const dc = sub(c(next[0]), ca); const dh = sub(h(next[1]), ha);
        const r = turn(dc, dh); const along = norm(dc); const kl = len(dh) / len(dc);
        maps.set(from, { to, r, f: (p) => { const q = sub(p, ca); const a = dot(q, along); return add(ha, N.rot(r, add(mulS(sub(q, mulS(along, a)), k), mulS(along, a * kl)))); } });
      });
    }
  }
  // Neck: from where the trunk leaves off, turned part of the way to the horse's.
  let at = trunk.f(c('Neck1'));
  for (let i = 0; i < NECK.length - 1; i++) {
    const [from, to] = NECK[i];
    const dc = sub(c(NECK[i + 1][0]), c(from)); const dh = sub(h(NECK[i + 1][1]), h(to));
    const r = turn(dc, dh, neck); const start = at; const ca = c(from);
    maps.set(from, { to, r, f: (p) => add(start, mulS(N.rot(r, sub(p, ca)), k)) });
    at = maps.get(from).f(c(NECK[i + 1][0]));
  }
  const skullAt = at; const cs = c('Scull'); const nod = turn([0, 1, 0], [0, 1, Math.tan(0.25 * neck)]);
  for (const [from, to] of Object.entries(HEAD)) maps.set(from, { to, r: nod, f: (p) => add(skullAt, mulS(N.rot(nod, sub(p, cs)), k)) });
  // The tail hangs from the rump as the animal's own does; the horse's bones only swing it.
  for (const [from, to] of TAIL) maps.set(from, { ...trunk, to });
  maps.scale = k;
  return maps;
}

const byte = (v) => Math.max(0, Math.min(255, Math.round((v + 1) * 127.5)));
const unbyte = (b) => b / 127.5 - 1;

/**
 * @param {Buffer} meshBuf   the animal's body
 * @param {Buffer} skelBuf   its own skeleton.nif
 * @param {Buffer} horseBuf  the horse's skeleton.nif
 * @returns {{ buf: Buffer, shapes: object[], scale: number }}
 */
function refit(meshBuf, skelBuf, horseBuf, options = {}) {
  const nif = N.parse(Buffer.from(meshBuf));
  const animal = N.readBones(N.parse(skelBuf)).bones;
  const horse = N.readBones(N.parse(horseBuf)).bones;
  const seat = horse.get('SaddleBone').world.t;
  // The saddle's own top is about 8 units under the bone the rider hangs on.
  const o = { neck: 0.6, backZ: seat[2] - 8, saddleY: seat[1], ...options };
  const shapes = N.readShapes(nif).filter((s) => s.skinned);
  const { buf } = nif;

  // At rest on its own skeleton.
  for (const s of shapes) {
    const own = s.bones.map((b) => { const w = animal.get(b.name); if (!w) throw new Error(`${b.name} is not in the animal's skeleton`); return N.mul(w.world, b.xf); });
    for (const v of s.verts) {
      v.rest = v.w.reduce((a, [i, w]) => add(a, mulS(N.apply(own[i], v.p), w)), [0, 0, 0]);
      v.main = v.w.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
      v.turn = own[v.main].r;
    }
  }
  const trunkPoints = shapes.flatMap((s) => s.verts.filter((v) => TRUNK[s.bones[v.main].name]).map((v) => v.rest));
  const maps = buildMaps(animal, horse, trunkPoints, o);

  const names = [...nif.strings];
  const rename = new Map();
  for (const s of shapes) {
    const target = s.bones.map((b) => { const m = maps.get(b.name); if (!m) throw new Error(`no horse bone for ${b.name}`); return m; });
    for (const v of s.verts) {
      v.out = v.w.reduce((a, [i, w]) => add(a, mulS(target[i].f(v.rest), w)), [0, 0, 0]);
      v.out.forEach((x, i) => buf.writeFloatLE(x, v.at + 4 * i));
      const r = N.mulR(target[v.main].r, v.turn);
      // The third axis is split over the fourth float and the two spare bytes.
      const bi = norm(N.rot(r, [buf.readFloatLE(v.at + 12), unbyte(buf[v.at + s.normalAt + 3]), unbyte(buf[v.at + s.tangentAt + 3])]));
      const n = norm(N.rot(r, [0, 1, 2].map((i) => unbyte(buf[v.at + s.normalAt + i]))));
      const t = norm(N.rot(r, [0, 1, 2].map((i) => unbyte(buf[v.at + s.tangentAt + i]))));
      n.forEach((x, i) => { buf[v.at + s.normalAt + i] = byte(x); });
      t.forEach((x, i) => { buf[v.at + s.tangentAt + i] = byte(x); });
      buf.writeFloatLE(bi[0], v.at + 12);
      buf[v.at + s.normalAt + 3] = byte(bi[1]);
      buf[v.at + s.tangentAt + 3] = byte(bi[2]);
      v.normal = n;
    }
    const writeXf = (at, xf) => { xf.r.forEach((x, i) => buf.writeFloatLE(x, at + 4 * i)); xf.t.forEach((x, i) => buf.writeFloatLE(x, at + 36 + 4 * i)); buf.writeFloatLE(xf.s, at + 48); };
    const sphere = (points) => {
      if (!points.length) return [0, 0, 0, 0];
      const lo = [0, 1, 2].map((i) => Math.min(...points.map((p) => p[i]))); const hi = [0, 1, 2].map((i) => Math.max(...points.map((p) => p[i])));
      const mid = mulS(add(lo, hi), 0.5);
      return [...mid, Math.max(...points.map((p) => len(sub(p, mid))))];
    };
    s.bones.forEach((b, i) => {
      const inv = N.invert(horse.get(target[i].to).world);
      writeXf(b.at, inv);
      sphere(s.verts.filter((v) => v.w.some(([j]) => j === i)).map((v) => N.apply(inv, v.out))).forEach((x, j) => buf.writeFloatLE(x, b.boundAt + 4 * j));
      rename.set(b.name, target[i].to);
    });
    const data = nif.blocks[buf.readInt32LE(nif.blocks[buf.readInt32LE(s.boundAt + 16)].at)];
    writeXf(data.at, N.IDENTITY);
    const own = N.readObject(nif, s.block);
    buf.fill(0, own.xfAt, own.xfAt + 52);
    [12, 28, 44, 48].forEach((d) => buf.writeFloatLE(1, own.xfAt + d));
    sphere(s.verts.map((v) => v.out)).forEach((x, i) => buf.writeFloatLE(x, s.boundAt + 4 * i));
  }

  // The body's own bone nodes take the horse's names and places (all under the root).
  const own = N.readBones(nif).byBlock;
  const horseIn = (name) => horse.get(name).world;
  const local = new Map();
  for (const [i, node] of own) {
    const to = rename.get(node.name);
    if (to) local.set(i, horseIn(to));
  }
  const parents = new Map();
  for (const [i, node] of own) for (const ch of node.children) if (own.has(ch)) parents.set(ch, i);
  const newWorld = (i) => {
    if (local.has(i)) return local.get(i);
    const up = parents.has(i) ? newWorld(parents.get(i)) : N.IDENTITY;
    return N.mul(up, own.get(i).xf);
  };
  for (const i of local.keys()) {
    const up = parents.has(i) ? newWorld(parents.get(i)) : N.IDENTITY;
    const xf = N.mul(N.invert(up), local.get(i));
    const { xfAt } = own.get(i);
    xf.t.forEach((x, j) => buf.writeFloatLE(x, xfAt + 4 * j));
    xf.r.forEach((x, j) => buf.writeFloatLE(x, xfAt + 12 + 4 * j));
    buf.writeFloatLE(xf.s, xfAt + 48);
  }
  for (let i = 0; i < names.length; i++) if (rename.has(names[i])) names[i] = rename.get(names[i]);
  return { buf: N.write(nif, names), shapes, scale: maps.scale };
}

module.exports = { refit, backHeight, TRUNK };
