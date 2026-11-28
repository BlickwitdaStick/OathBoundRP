/**
 * Recolours a texture into a hold palette: every pixel is sorted by colour
 * into metal (grey), leather (warm), cloth (any other hue) or trim (bright
 * yellow: gold and brass) and moved onto that part's palette colour, keeping
 * its light and shade. The sorting is soft, so edges between parts blend.
 */
'use strict';

function rgbToHsv(r, g, b) {
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return [h, max ? d / max : 0, max];
}

function hsvToRgb(h, s, v) {
  const c = v * s; const x = c * (1 - Math.abs(((h / 60) % 2) - 1)); const m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}

const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

/**
 * @param {Uint8ClampedArray} rgba
 * @param {{metal:{tint:number[],shade:number}, leather:{hue:number,sat:number,shade:number},
 *          cloth:{hue:number,sat:number,shade:number}, trim?:'metal'|'keep'}} palette
 */
function recolor(rgba, palette) {
  const out = new Uint8ClampedArray(rgba);
  const { metal, leather, cloth } = palette;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i] / 255; const g = rgba[i + 1] / 255; const b = rgba[i + 2] / 255;
    const [h, s, v] = rgbToHsv(r, g, b);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    // Metal: luminance on a cool dark-iron tint.
    const m = [lum * metal.tint[0] * metal.shade, lum * metal.tint[1] * metal.shade, lum * metal.tint[2] * metal.shade];

    // Leather and wood: warm hues.
    const lw = 1 - smooth(45, 70, hueDist(h, 25));
    const l = hsvToRgb(leather.hue, Math.min(1, Math.max(s, 0.25) * leather.sat), v * leather.shade);

    // Cloth: every other hue.
    const c = hsvToRgb(cloth.hue, Math.min(1, Math.max(s * cloth.sat, cloth.minSat || 0.2)), v * cloth.shade);

    // Gold and brass trim: bright saturated yellow.
    const trimW = palette.trim === 'keep' ? 0 : smooth(0.3, 0.45, s) * smooth(0.4, 0.55, v) * (1 - smooth(10, 22, hueDist(h, 45)));

    const colored = smooth(palette.greyBelow || 0.1, (palette.greyBelow || 0.1) + 0.1, s);
    let px = [0, 1, 2].map((k) => colored * (lw * l[k] + (1 - lw) * c[k]) + (1 - colored) * m[k]);
    if (trimW) px = px.map((x, k) => x * (1 - trimW) + m[k] * 1.25 * trimW);
    out[i] = px[0] * 255; out[i + 1] = px[1] * 255; out[i + 2] = px[2] * 255;
  }
  return out;
}

module.exports = { recolor, rgbToHsv, hsvToRgb };
