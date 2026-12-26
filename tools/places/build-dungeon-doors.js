'use strict';
/**
 * Writes skymp/gamemode/data/dungeon-doors.json: what would shut players out of
 * a dungeon for good.
 *
 *   node tools/places/build-dungeon-doors.js [--load-order <file.json>] [--print]
 *
 *   open   gates and bridges nothing on the server ever moves (a quest did in
 *          the game). dungeon-doors-service.js moves them when a player comes.
 *   press  levers and chains that do not reach their gate by themselves, and
 *          the levers of the pillar puzzles in UNSOLVED. Also the keyhole of a
 *          claw door that takes no claw.
 *   claws  keyholes whose claw no player can get, with that claw.
 *
 * Every lever, plate and trigger that points at a gate is used once on the real
 * server module with the real scripts; the gates that did not move are looked
 * at. Doors barred from the other side and the other puzzles are left as they are.
 *
 * An entry is [gate, what the engine lets it be moved by, animation]; the last
 * two may be null. With an animation the gate's own script is not used.
 */

const fs = require('fs');
const path = require('path');
const { fork } = require('child_process');
const G = path.resolve(__dirname, '../../skymp/gamemode');
const check = require(path.join(G, 'scripts/check-spawns'));

const OUT = path.join(G, 'data/dungeon-doors.json');
const JOBS = 4;
const HIDDEN = 0x820;
const DUNGEON = /Dungeon|Crypt|Lair|Hive|Automaton|Camp|Fort|Clearable|Ruin/;
const GATE = /^(PortGatePole|NorPortcullis|ImpSmallPortGate|ImpPortGate|NorSecRm|NorRetractableBridge|DweRetractable|DLC2DweRetractable|BSKAylPort|CasPortcullis|CYR\w*Portcullis|soljundsPortcullis|dunUstenPuzGate|DLC2DwePtnWall)/i;
const HANDLE = /lever|pullbar|pullchain|button/i;
const PUZZLE = /puzzle/i;
/** Trying every combination on the server module opened nothing here (2026-12-25). */
const UNSOLVED = /^(GeirmundsHall|Skuldafn|Saarthal|Folgunthur|YngolBarrow|HalldirsCairn|DLC2KolbjornBarrow)/;

function argOf(name) { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function scriptsOf(b) {
  const out = [];
  let o = 6;
  for (let n = b.readUInt16LE(4); n > 0; n--) {
    const l = b.readUInt16LE(o);
    out.push(b.toString('latin1', o + 2, o + 2 + l));
    o += 3 + l;
    if (b.readUInt16LE(o)) break; // properties: the later names are not needed
    o += 2;
  }
  return out;
}

function read(loadOrder) {
  const refs = new Map();
  const world = check.readPlugins(loadOrder, {
    alsoRead: ['ACTI', 'DOOR', 'MISC', 'CONT'],
    onReference: (r) => refs.set(r.id, { id: r.id, cell: r.cell, g: r.g, flags: r.flags, f: r.fields() })
  });
  const baseOf = (r) => { const n = check.field(r.f, 'NAME'); return n ? world.flat.get(r.g(n.readUInt32LE(0))) : null; };
  const scripts = (r) => [r.f, (baseOf(r) || { raw: [] }).raw].flatMap((f) => { const v = check.field(f, 'VMAD'); return v ? scriptsOf(v) : []; });
  const inside = [];
  for (const r of refs.values()) {
    const cell = world.cells.get(r.cell);
    if (cell && cell.interior && !/^E3|Test|^QA/i.test(cell.edid) && check.keywordsOf(world, cell).some((k) => DUNGEON.test(k))) inside.push(r);
  }
  const gates = new Map();
  for (const r of inside) {
    const b = baseOf(r);
    if (!b || b.type !== 'ACTI' || !GATE.test(check.nameOf(world, b.id)) || r.flags & HIDDEN || check.field(r.f, 'XESP')) continue;
    if (scripts(r).length) gates.set(r.id, { r, name: check.nameOf(world, b.id), by: new Set() });
  }
  for (const r of inside) {
    for (const [type, d] of r.f) {
      if (type !== 'VMAD' && type !== 'XLKR' && type !== 'XAPR') continue;
      for (let o = 0; o + 4 <= d.length; o += type === 'VMAD' ? 1 : 4) {
        const local = d.readUInt32LE(o);
        const id = local ? r.g(local) : 0;
        if (type === 'XAPR' && o === 0 && gates.has(r.id) && refs.has(id)) {
          gates.get(r.id).by.add(id);
          gates.get(r.id).parent = gates.get(r.id).parent || id;
        }
        if (id !== r.id && gates.has(id)) gates.get(id).by.add(r.id);
      }
    }
  }
  return { world, refs, inside, gates, baseOf, scripts };
}

/** Child: uses every opener of its share of the gates, then sends back which gates moved. */
async function press(loadOrder, shard) {
  const { gates } = read(loadOrder);
  const mine = [...gates.values()].filter((g) => g.r.cell % JOBS === shard);
  const { server: s, dir } = await check.bootServer(loadOrder);
  const moved = new Set();
  for (const fn of ['PlayAnimation', 'PlayAnimationAndWait', 'PlayGamebryoAnimation']) {
    s.registerPapyrusFunction('method', 'ObjectReference', fn, (self) => { try { moved.add(s.getIdFromDesc(self.desc)); } catch { /* not a placed thing */ } return true; });
  }
  const timer = setInterval(() => s.tick(), 10);
  const me = s.createActor(0, [0, 0, 0], 0, 0x3c, 5);
  const arg = (id) => ({ type: 'form', desc: s.getDescFromId(id) });
  const use = (id, by = me) => { try { s.get(id, 'pos'); s.get(by, 'pos'); s.callPapyrusFunction('method', 'ObjectReference', 'Activate', arg(id), [arg(by), false]); } catch { /* not loaded */ } };
  const used = new Set();
  const goTo = (g) => s.set(me, 'locationalData', { pos: [0, 0, 0], rot: [0, 0, 0], cellOrWorldDesc: s.getDescFromId(g.r.cell) });
  for (const g of mine) {
    try { goTo(g); } catch { continue; }
    try { s.get(g.r.id, 'pos'); } catch { continue; }
    for (const id of g.by) if (!used.has(id)) { used.add(id); use(id); }
    await sleep(4);
  }
  await sleep(6000);
  const byItself = [];
  const still = mine.filter((g) => !moved.has(g.r.id));
  for (const g of still) {
    try { goTo(g); } catch { continue; }
    use(g.r.id, g.parent || me);
    await sleep(4);
  }
  await sleep(2000);
  for (const g of still) if (moved.has(g.r.id)) byItself.push(g.r.id);
  const never = still.filter((g) => !moved.has(g.r.id)).map((g) => g.r.id);
  clearInterval(timer);
  process.send({ dir, byItself, never }, () => process.exit(0));
}

function clawsOf({ world, refs, inside, baseOf, scripts }) {
  const holders = new Map();
  for (const b of world.flat.values()) {
    if (b.type !== 'CONT') continue;
    for (const f of b.raw) if (f[0] === 'CNTO') holders.set(b.g(f[1].readUInt32LE(0)), [...(holders.get(b.g(f[1].readUInt32LE(0))) || []), b.id]);
  }
  const placed = new Set();
  for (const r of refs.values()) {
    const cell = world.cells.get(r.cell);
    const b = baseOf(r);
    if (b && !(r.flags & HIDDEN) && cell && !/^E3|Test|^QA/i.test(cell.edid)) placed.add(b.id);
  }
  const claws = {};
  for (const r of inside) {
    if (!scripts(r).some((n) => /^HallofStoriesKeyhole/i.test(n))) continue;
    for (const f of [...r.f, ...baseOf(r).raw]) {
      if (f[0] !== 'VMAD') continue;
      const g = r.f.includes(f) ? r.g : baseOf(r).g;
      const i = f[1].toString('latin1').toLowerCase().indexOf('mymiscobject');
      if (i < 0) continue;
      // Format 1 has the form first, format 2 last.
      const claw = g(f[1].readUInt32LE(i + 12 + 2 + (f[1].readUInt16LE(2) === 1 ? 0 : 4)));
      if (!placed.has(claw) && !(holders.get(claw) || []).some((c) => placed.has(c))) claws[r.id] = claw;
      break;
    }
  }
  return claws;
}

async function main() {
  const file = argOf('--load-order') || path.join(check.DATA, 'manifest.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const loadOrder = Array.isArray(raw) ? raw : raw.loadOrder;
  if (loadOrder.length < 20) throw new Error(`${file} lists only ${loadOrder.length} plugins`);
  if (argOf('--shard') !== null) return press(loadOrder, Number(argOf('--shard')));

  const parts = await Promise.all(Array.from({ length: JOBS }, (_, i) => new Promise((resolve, reject) => {
    const child = fork(__filename, ['--shard', String(i), '--load-order', path.resolve(file)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    let result = null;
    child.on('message', (m) => { result = m; });
    child.on('exit', (code) => (result ? resolve(result) : reject(new Error(`part ${i} ended with ${code}`))));
  })));
  for (const { dir } of parts) if (path.basename(dir).startsWith('check-spawns-')) fs.rmSync(dir, { recursive: true, force: true });

  const data = read(loadOrder);
  const { server } = await check.bootServer(loadOrder);
  const desc = (id) => server.getDescFromId(id);
  const nameOfRef = (id) => { const r = data.refs.get(id); const b = r && data.baseOf(r); return b ? check.nameOf(data.world, b.id) : ''; };
  const standsOpen = (g) => [g.r.f, data.baseOf(g.r).raw].some((f) => {
    const v = check.field(f, 'VMAD');
    const i = v ? v.toString('latin1').toLowerCase().indexOf('isopen') : -1;
    return i >= 0 && v[i + 8] === 1;
  });
  const animation = (g) => (/Bridge|Stairs/i.test(g.name) ? 'lower' : /^NorSecRm|^ImpSmallPortGate$/.test(g.name) ? 'close' : /DwePtnWall/.test(g.name) ? 'stage1' : 'open');
  const entry = (g, byScript) => [desc(g.r.id), byScript && g.parent ? desc(g.parent) : null, byScript ? null : animation(g)];
  const open = {};
  const pressed = {};
  const report = [];
  const byItself = new Set(parts.flatMap((p) => p.byItself));
  for (const id of [...byItself, ...parts.flatMap((p) => p.never)]) {
    const g = data.gates.get(id);
    if (standsOpen(g)) continue;
    const by = [...g.by];
    const puzzle = by.some((o) => PUZZLE.test(nameOfRef(o)) || data.refs.has(o) && data.scripts(data.refs.get(o)).some((n) => /pillarpuzzle|catalever/i.test(n)));
    if (puzzle && !UNSOLVED.test(check.dungeonKey(data.world, data.world.cells.get(g.r.cell)))) continue;
    const handles = by.filter((o) => HANDLE.test(nameOfRef(o)));
    for (const h of handles) (pressed[desc(h)] = pressed[desc(h)] || []).push(entry(g, false));
    if (!handles.length) (open[desc(g.r.cell)] = open[desc(g.r.cell)] || []).push(entry(g, byItself.has(id)));
    report.push(`${check.dungeonKey(data.world, data.world.cells.get(g.r.cell))} ${g.name} ${handles.length ? `by ${nameOfRef(handles[0])}` : 'opens on arrival'}`);
  }
  // A claw door that takes no claw (somebody opened it in a quest): its keyhole opens it.
  for (const k of data.inside) {
    const words = [k.f, (data.baseOf(k) || { raw: [] }).raw].map((f) => check.field(f, 'VMAD')).filter(Boolean).map((v) => v.toString('latin1').toLowerCase()).join(' ');
    if (!data.scripts(k).some((n) => /^HallofStoriesKeyhole/i.test(n)) || /mymiscobject|activationalwayssucceeds/.test(words)) continue;
    const v = check.field(k.f, 'VMAD');
    const pieces = new Set([k.id]);
    for (let o = 0; v && o + 4 <= v.length; o++) {
      const id = k.g(v.readUInt32LE(o));
      if (/^PuzzleDoor/.test(nameOfRef(id))) pieces.add(id);
    }
    pressed[desc(k.id)] = [...pieces].map((id) => [desc(id), null, 'Open']);
    report.push(`${check.dungeonKey(data.world, data.world.cells.get(k.cell))} door by its keyhole, ${pieces.size} pieces`);
  }
  const claws = Object.fromEntries(Object.entries(clawsOf(data)).map(([k, v]) => [desc(Number(k)), desc(v)]));
  const lines = (o) => Object.entries(o).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n');
  fs.writeFileSync(OUT, `{\n "open": {\n${lines(open)}\n },\n "press": {\n${lines(pressed)}\n },\n "claws": {\n${lines(claws)}\n }\n}\n`);
  if (process.argv.includes('--print')) {
    const n = {};
    for (const l of report) n[l] = (n[l] || 0) + 1;
    console.log(Object.entries(n).sort().map(([l, c]) => `${c}x ${l}`).join('\n'));
    for (const [k, v] of Object.entries(claws)) console.log(`claw ${k} ${nameOfRef(server.getIdFromDesc(k))} ${check.nameOf(data.world, server.getIdFromDesc(v))}`);
  }
  if (process.argv.includes('--print')) for (const id of parts.flatMap((p) => p.never)) console.log(`never moves: ${check.dungeonKey(data.world, data.world.cells.get(data.gates.get(id).r.cell))} ${data.gates.get(id).name} ${desc(id)} by ${[...data.gates.get(id).by].map(nameOfRef).join(' ')}`);
  console.log(`${data.gates.size} gates: ${Object.values(open).flat().length} open on arrival, ${Object.keys(pressed).length} levers helped, ${Object.keys(claws).length} claws given.`);
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });
