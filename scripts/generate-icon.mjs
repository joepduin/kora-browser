import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '../build');
fs.mkdirSync(buildDir, { recursive: true });

// CRC32 helper for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function drawRoundedIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const pad = size * 0.06;
  const half = size / 2 - pad;
  const corner = size * 0.22;

  function sdRoundedBox(px, py, bx, by, r) {
    const qx = Math.abs(px) - bx + r;
    const qy = Math.abs(py) - by + r;
    const ox = Math.max(qx, 0);
    const oy = Math.max(qy, 0);
    return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
  }

  function sdSegment(px, py, ax, ay, bx, by) {
    const pax = px - ax;
    const pay = py - ay;
    const bax = bx - ax;
    const bay = by - ay;
    const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
    return Math.hypot(pax - bax * h, pay - bay * h);
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5 - cx;
      const py = y + 0.5 - cy;
      const dBox = sdRoundedBox(px, py, half, half, corner);

      const idx = (y * size + x) * 4;
      if (dBox > 1.2) {
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 0;
        continue;
      }

      const boxAlpha = Math.max(0, Math.min(1, 0.8 - dBox));

      // Subtle monochrome charcoal gradient + crisp white/silver K-cursor geometric mark
      const grad = (y / size) * 14;
      let r = 18 + Math.round(grad);
      let g = 19 + Math.round(grad);
      let b = 22 + Math.round(grad);

      // Hairline inner border
      if (dBox > -size * 0.018 && dBox <= 0) {
        r += 24;
        g += 25;
        b += 28;
      }

      // Geometric 'K' + precision cursor motif
      const s = size * 0.23;
      const stroke = size * 0.055;
      const dStem = sdSegment(px, py, -s * 0.72, -s * 0.85, -s * 0.72, s * 0.85);
      const dUpper = sdSegment(px, py, -s * 0.52, 0, s * 0.72, -s * 0.85);
      const dLower = sdSegment(px, py, -s * 0.25, -s * 0.1, s * 0.78, s * 0.85);
      const dMark = Math.min(dStem, dUpper, dLower) - stroke;

      // Small orbital precision dot (emerald-silver highlight, monochrome-clean)
      const dDot = Math.hypot(px - s * 0.82, py - -s * 0.85) - size * 0.048;

      if (dMark < 1.0) {
        const t = Math.max(0, Math.min(1, 0.85 - dMark));
        r = Math.round(r * (1 - t) + 245 * t);
        g = Math.round(g * (1 - t) + 245 * t);
        b = Math.round(b * (1 - t) + 247 * t);
      }
      if (dDot < 1.0) {
        const t = Math.max(0, Math.min(1, 0.85 - dDot));
        r = Math.round(r * (1 - t) + 16 * t);
        g = Math.round(g * (1 - t) + 185 * t);
        b = Math.round(b * (1 - t) + 129 * t);
      }

      buf[idx] = Math.min(255, r);
      buf[idx + 1] = Math.min(255, g);
      buf[idx + 2] = Math.min(255, b);
      buf[idx + 3] = Math.round(boxAlpha * 255);
    }
  }
  return buf;
}

function encodeIco(pngBuffers) {
  // Each entry: { size, data }
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;
  for (const item of pngBuffers) {
    const entry = Buffer.alloc(16);
    entry[0] = item.size >= 256 ? 0 : item.size;
    entry[1] = item.size >= 256 ? 0 : item.size;
    entry[2] = 0; // palette
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(item.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += item.data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngBuffers.map((p) => p.data)]);
}

const png256 = encodePng(256, 256, drawRoundedIcon(256));
const png64 = encodePng(64, 64, drawRoundedIcon(64));
const png32 = encodePng(32, 32, drawRoundedIcon(32));

fs.writeFileSync(path.join(buildDir, 'icon.png'), png256);
fs.writeFileSync(
  path.join(buildDir, 'icon.ico'),
  encodeIco([
    { size: 32, data: png32 },
    { size: 64, data: png64 },
    { size: 256, data: png256 },
  ])
);

console.log('Generated build/icon.png and build/icon.ico');
