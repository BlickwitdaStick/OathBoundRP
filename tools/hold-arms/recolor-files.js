#!/usr/bin/env node
/**
 * Writes recoloured copies of vanilla textures.
 *   node recolor-files.js <palette.json> <outdir> <src>=<dst> [...]
 * src: Data-relative vanilla texture; dst: Data-relative output path (under outdir).
 * The output keeps the source's alpha and is BC3 when it had alpha, BC1 otherwise.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { texture } = require('./assets');
const dds = require('./dds');
const { recolor } = require('./recolor');

function recolorFile(palette, src, outFile) {
  const buf = texture(src);
  if (!buf) throw new Error(`texture not found: ${src}`);
  const img = dds.decode(buf);
  const re = palette ? recolor(img.rgba, palette) : img.rgba;
  let alpha = false;
  for (let i = 3; i < re.length; i += 4) if (re[i] < 250) { alpha = true; break; }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, dds.encode(re, img.width, img.height, alpha ? 'BC3' : 'BC1'));
  return { width: img.width, alpha };
}

module.exports = { recolorFile };

if (require.main === module) {
  const [paletteFile, outdir, ...pairs] = process.argv.slice(2);
  const palette = paletteFile === '-' ? null : JSON.parse(fs.readFileSync(paletteFile, 'utf8'));
  for (const pair of pairs) {
    const [src, dst] = pair.split('=');
    const r = recolorFile(palette, src, path.join(outdir, (dst || src).replace(/\\/g, '/').toLowerCase()));
    console.log(`${dst || src} ${r.width}${r.alpha ? ' alpha' : ''}`);
  }
}
