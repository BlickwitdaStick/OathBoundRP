/**
 * The Notice Board of every hold: the candle board of The Notice Board SE (Nexus 3218), its
 * frame painted in the hold's colour and the hold's name on the sign.
 *   node tools/crafting/build-notice-boards.js <folder with the files of that mod> <out> [<out>...]
 * Writes meshes/oathbound/boards and textures/oathbound/boards. The records: build-written-texts.js.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { BOARDS } = require('../../skymp/gamemode/core/written-texts');

const COLORS = {
  whiterun: [206, 160, 62], solitude: [176, 52, 46], riften: [128, 78, 152], windhelm: [58, 92, 158], markarth: [104, 138, 82], falkreath: [48, 98, 58],
  morthal: [52, 122, 122], dawnstar: [196, 104, 44], winterhold: [138, 178, 200], bruma: [108, 66, 40], raven_rock: [66, 62, 66], skaal_village: [204, 196, 176]
};
/** Rectangles [x0, y0, x1, y1] of the 1024 texture: the dark wood of the frame, and the sign. */
const FRAME = [[0, 476, 468, 1024], [396, 0, 461, 476], [571, 36, 687, 595], [807, 0, 872, 1024]];
const PLAIN = [[139, 542, 415, 945], [807, 488, 872, 1024]];
const SIGN = [594, 618, 678, 996];
/** Bare wood that covers the old words. */
const WOOD = [486, 285];
const INK = [24, 18, 14];
const TEXT = { width: 340, height: 76 };

const within = (r, x, y) => x >= r[0] && x < r[2] && y >= r[1] && y < r[3];

/** The hold names as grey pictures, drawn by Windows. */
function drawNames() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boards-'));
  const names = BOARDS.map((b) => `'${b.hold}|${b.name}'`).join(',');
  const script = `Add-Type -AssemblyName System.Drawing
foreach ($n in @(${names})) { $hold, $name = $n.Split('|')
$b = New-Object Drawing.Bitmap ${TEXT.width}, ${TEXT.height}, ([Drawing.Imaging.PixelFormat]::Format24bppRgb); $g = [Drawing.Graphics]::FromImage($b); $g.TextRenderingHint = 'AntiAlias'
$size = 60; do { $size--; $f = New-Object Drawing.Font 'Book Antiqua', $size, ([Drawing.FontStyle]::Bold), ([Drawing.GraphicsUnit]::Pixel); $m = $g.MeasureString($name, $f) } while ($m.Width -gt ${TEXT.width})
$g.DrawString($name, $f, [Drawing.Brushes]::White, (${TEXT.width} - $m.Width) / 2, (${TEXT.height} - $m.Height) / 2)
$b.Save("${dir}\\$hold.bmp", [Drawing.Imaging.ImageFormat]::Bmp) }`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
  return (hold) => {
    const bmp = fs.readFileSync(path.join(dir, `${hold}.bmp`));
    const start = bmp.readUInt32LE(10);
    const row = Math.ceil((TEXT.width * 3) / 4) * 4;
    return (x, y) => (x < 0 || y < 0 || x >= TEXT.width || y >= TEXT.height ? 0 : bmp[start + (TEXT.height - 1 - y) * row + x * 3] / 255);
  };
}

const from565 = (v) => [((v >> 11) * 255) / 31, (((v >> 5) & 63) * 255) / 63, ((v & 31) * 255) / 31];
const to565 = (c) => (Math.round((c[0] * 31) / 255) << 11) | (Math.round((c[1] * 63) / 255) << 5) | Math.round((c[2] * 31) / 255);
function paletteOf(a, b) {
  const [A, B] = [from565(a), from565(b)];
  const mix = (p, q, d) => A.map((v, i) => (v * p + B[i] * q) / d);
  return a > b ? [A, B, mix(2, 1, 3), mix(1, 2, 3)] : [A, B, mix(1, 1, 2), [0, 0, 0]];
}

function decode(dds, at, size) {
  const out = new Float32Array(size * size * 3);
  for (let y = 0; y < size; y += 4) {
    for (let x = 0; x < size; x += 4, at += 8) {
      const colors = paletteOf(dds.readUInt16LE(at), dds.readUInt16LE(at + 2));
      const bits = dds.readUInt32LE(at + 4);
      for (let i = 0; i < 16; i++) out.set(colors[(bits >>> (2 * i)) & 3], ((y + (i >> 2)) * size + x + (i & 3)) * 3);
    }
  }
  return out;
}

function encodeBlock(dds, at, pixels) {
  const light = (c) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
  const sorted = [...pixels].sort((a, b) => light(a) - light(b));
  let [hi, lo] = [to565(sorted[15]), to565(sorted[0])];
  if (hi < lo) [hi, lo] = [lo, hi];
  const colors = hi === lo ? [from565(hi)] : paletteOf(hi, lo);
  let bits = 0;
  pixels.forEach((p, i) => {
    const far = colors.map((c) => (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2);
    bits |= far.indexOf(Math.min(...far)) << (2 * i);
  });
  dds.writeUInt16LE(hi, at);
  dds.writeUInt16LE(lo, at + 2);
  dds.writeUInt32LE(bits >>> 0, at + 4);
}

function paint(source, color, textAt) {
  const dds = Buffer.from(source);
  const size = dds.readUInt32LE(16);
  const mips = dds.readUInt32LE(28);
  const old = decode(dds, 128, size);
  const now = Float32Array.from(old);
  const touched = new Uint8Array(size * size);
  const [cx, cy] = [(SIGN[0] + SIGN[2]) / 2, (SIGN[1] + SIGN[3]) / 2];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (within(SIGN, x, y)) {
        const from = ((WOOD[1] + y - SIGN[1]) * size + WOOD[0] + ((x - SIGN[0]) % 78)) * 3;
        const ink = textAt(Math.round(cy - y + TEXT.width / 2), Math.round(x - cx + TEXT.height / 2)) * 0.88;
        for (let k = 0; k < 3; k++) now[i * 3 + k] = old[from + k] * (1 - ink) + INK[k] * ink;
        touched[i] = 1;
      } else if (FRAME.some((r) => within(r, x, y)) && !PLAIN.some((r) => within(r, x, y))) {
        // Worn paint: the grain stays, the light parts take the colour.
        const light = (old[i * 3] + old[i * 3 + 1] + old[i * 3 + 2]) / 3 / 82;
        for (let k = 0; k < 3; k++) now[i * 3 + k] = Math.min(255, old[i * 3 + k] * 0.38 + color[k] * light * 0.46);
        touched[i] = 1;
      }
    }
  }
  let at = 128;
  for (let m = 0, w = size; m < mips; m++, w = Math.max(1, w >> 1)) {
    const step = size / w;
    for (let by = 0; by < w; by += 4) {
      for (let bx = 0; bx < w; bx += 4, at += 8) {
        const colors = paletteOf(dds.readUInt16LE(at), dds.readUInt16LE(at + 2));
        const bits = dds.readUInt32LE(at + 4);
        let changed = false;
        const pixels = Array.from({ length: 16 }, (_, i) => {
          const [x, y] = [Math.min(w - 1, bx + (i & 3)), Math.min(w - 1, by + (i >> 2))];
          const sum = [0, 0, 0];
          let hits = 0;
          for (let v = y * step; v < (y + 1) * step; v++) {
            for (let u = x * step; u < (x + 1) * step; u++) {
              const p = v * size + u;
              hits += touched[p];
              for (let k = 0; k < 3; k++) sum[k] += now[p * 3 + k];
            }
          }
          if (!hits) return colors[(bits >>> (2 * i)) & 3];
          changed = true;
          return sum.map((s) => s / (step * step));
        });
        if (changed) encodeBlock(dds, at, pixels);
      }
    }
  }
  return dds;
}

/** The model with other texture paths; the block that holds them keeps its size in the header. */
function retexture(source, swap) {
  let p = source.indexOf(10) + 1 + 4 + 1 + 4;
  const blocks = source.readUInt32LE(p);
  p += 8;
  for (let i = 0; i < 3; i++) p += 1 + source[p];
  const types = source.readUInt16LE(p);
  p += 2;
  for (let i = 0; i < types; i++) p += 4 + source.readUInt32LE(p);
  p += blocks * 2;
  const sizesAt = p;
  p += blocks * 4;
  const strings = source.readUInt32LE(p);
  p += 8;
  for (let i = 0; i < strings; i++) p += 4 + source.readUInt32LE(p);
  p += 4 + 4 * source.readUInt32LE(p);
  const head = Buffer.from(source.subarray(0, p));
  const parts = [head];
  let swapped = 0;
  for (let i = 0; i < blocks; i++) {
    const size = source.readUInt32LE(sizesAt + i * 4);
    let block = source.subarray(p, p + size);
    p += size;
    for (const [from, to] of swap) {
      const at = block.toString('latin1').toLowerCase().indexOf(from);
      if (at < 0 || block.readUInt32LE(at - 4) !== from.length) continue;
      const length = Buffer.alloc(4);
      length.writeUInt32LE(to.length);
      block = Buffer.concat([block.subarray(0, at - 4), length, Buffer.from(to, 'latin1'), block.subarray(at + from.length)]);
      swapped++;
    }
    head.writeUInt32LE(block.length, sizesAt + i * 4);
    parts.push(block);
  }
  if (swapped !== swap.length) throw new Error('The model does not have the expected textures.');
  return Buffer.concat([...parts, source.subarray(p)]);
}

function main([from, ...outs]) {
  if (!from || !outs.length) throw new Error('Usage: node tools/crafting/build-notice-boards.js <mod files> <out> [<out>...]');
  const read = (name) => fs.readFileSync(path.join(from, name));
  const [mesh, picture, normal] = [read('manny_up_noticeboardmeshcandle.nif'), read('manny_up_noticeboard.dds'), read('manny_up_noticeboard_n.dds')];
  const names = drawNames();
  const files = [['textures/oathbound/boards/board_n.dds', normal]];
  for (const b of BOARDS) {
    files.push([`textures/oathbound/boards/${b.hold}.dds`, paint(picture, COLORS[b.hold], names(b.hold))]);
    files.push([`meshes/oathbound/boards/${b.hold}.nif`, retexture(mesh, [
      ['textures\\manny\\up\\manny_up_noticeboard.dds', `textures\\oathbound\\boards\\${b.hold}.dds`],
      ['textures\\manny\\up\\manny_up_noticeboard_n.dds', 'textures\\oathbound\\boards\\board_n.dds']
    ])]);
  }
  for (const out of outs) {
    for (const [name, data] of files) {
      const file = path.join(out, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
    }
    console.log(`${files.length} files in ${out}`);
  }
}

main(process.argv.slice(2));
