/**
 * Minimal Skyrim SE NIF reader (20.2.0.7, BS version 100): the shapes of a
 * mesh in block order, each with its name and the textures of its lighting
 * shader. Enough to write alternate texture sets (ARMA MO2S/MO3S...).
 */
'use strict';

const SHAPES = new Set(['BSTriShape', 'BSDynamicTriShape', 'BSSubIndexTriShape', 'NiTriShape', 'NiTriStrips', 'BSLODTriShape', 'BSMeshLODTriShape']);

function readNif(buf) {
  let p = buf.indexOf(0x0a) + 1;
  const version = buf.readUInt32LE(p); p += 4;
  if (version !== 0x14020007) throw new Error(`unsupported NIF version ${version.toString(16)}`);
  p += 1; // endian
  p += 4; // user version
  const numBlocks = buf.readUInt32LE(p); p += 4;
  const bsver = buf.readUInt32LE(p); p += 4;
  for (let i = 0; i < 3; i++) p += 1 + buf[p]; // author, process script, export script
  if (bsver >= 103) p += 1 + buf[p];
  const numTypes = buf.readUInt16LE(p); p += 2;
  const types = [];
  for (let i = 0; i < numTypes; i++) { const l = buf.readUInt32LE(p); p += 4; types.push(buf.toString('latin1', p, p + l)); p += l; }
  const typeOf = [];
  for (let i = 0; i < numBlocks; i++) { typeOf.push(types[buf.readUInt16LE(p) & 0x7fff]); p += 2; }
  const sizes = [];
  for (let i = 0; i < numBlocks; i++) { sizes.push(buf.readUInt32LE(p)); p += 4; }
  const numStrings = buf.readUInt32LE(p); p += 8;
  const strings = [];
  for (let i = 0; i < numStrings; i++) { const l = buf.readUInt32LE(p); p += 4; strings.push(buf.toString('latin1', p, p + l)); p += l; }
  const numGroups = buf.readUInt32LE(p); p += 4 + numGroups * 4;
  const offsets = [];
  for (let i = 0; i < numBlocks; i++) { offsets.push(p); p += sizes[i]; }

  const str = (i) => (i >= 0 && i < strings.length ? strings[i] : '');
  // NiObjectNET at o: name, extra data list, controller. Returns [name, next offset].
  const objectNet = (o) => {
    const name = str(buf.readInt32LE(o)); o += 4;
    const n = buf.readUInt32LE(o); o += 4 + n * 4;
    return [name, o + 4];
  };
  const textureSet = (ref) => {
    if (ref < 0 || typeOf[ref] !== 'BSShaderTextureSet') return null;
    let o = offsets[ref];
    const n = buf.readInt32LE(o); o += 4;
    const list = [];
    for (let i = 0; i < n; i++) { const l = buf.readUInt32LE(o); o += 4; list.push(buf.toString('latin1', o, o + l)); o += l; }
    return list;
  };
  const shader = (ref) => {
    if (ref < 0 || typeOf[ref] !== 'BSLightingShaderProperty') return null;
    let o = offsets[ref];
    const shaderType = bsver < 130 ? buf.readUInt32LE(o) : null; if (bsver < 130) o += 4;
    const [name, after] = objectNet(o); o = after;
    o += 8 + 16; // flags 1/2, uv offset, uv scale
    return { name, shaderType, textures: textureSet(buf.readInt32LE(o)) };
  };

  const shapes = [];
  for (let i = 0; i < numBlocks; i++) {
    const type = typeOf[i];
    if (!SHAPES.has(type)) continue;
    let [name, o] = objectNet(offsets[i]);
    o += 4 + 12 + 36 + 4 + 4; // flags, translation, rotation, scale, collision
    let shaderRef = -1;
    if (type.startsWith('Ni')) {
      o += 4 + 4; // data, skin instance
      const numMat = buf.readUInt32LE(o); o += 4 + numMat * 8 + 4 + 1; // names+extra, active, dirty
      shaderRef = buf.readInt32LE(o);
    } else {
      o += 16 + 4; // bounding sphere, skin
      shaderRef = buf.readInt32LE(o);
    }
    shapes.push({ block: i, type, name, shader: shader(shaderRef) });
  }
  return { bsver, shapes, strings };
}

module.exports = { readNif };
