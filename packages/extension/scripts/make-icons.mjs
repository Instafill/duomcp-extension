// Draws the Duo MCP cursor mark (docs/brand) on a blue rounded square as PNGs: icons/icon16/48/128.png.
// No image library: a tiny PNG writer over node:zlib, 4x supersampling for smooth edges.   node scripts/make-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'icons');
fs.mkdirSync(out, { recursive: true });

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
function png(size, px) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// shape in unit coordinates (0..1): returns [r,g,b,a] or null. The Duo MCP cursor (static/favicon.svg: a white cursor
// whose tail fades out, on a blue rounded square).
const inPoly = (px, py, pts) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i], [xj, yj] = pts[j]; if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) c = !c; } return c; };
const BODY = [[29, 14], [106, 60], [80, 70], [62.5, 82.5], [45, 103]];
const TAIL = [[80, 70], [99, 101], [81.5, 113.5], [62.5, 82.5]];
function shade(x, y) {
  const r = 0.22; // corner radius of the square
  const cx = Math.min(Math.max(x, r), 1 - r), cy = Math.min(Math.max(y, r), 1 - r);
  if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) return null;
  const bg = [31, 79, 214];
  // tile pixel -> mark units (the SVG's translate(64 64) scale(.82) translate(-64 -60))
  const ux = (x * 128 - 64) / 0.82 + 64, uy = (y * 128 - 64) / 0.82 + 60;
  if (inPoly(ux, uy, BODY)) return [255, 255, 255, 255];
  if (inPoly(ux, uy, TAIL)) {
    const t = Math.max(0, Math.min(1, ((ux - 71) * 19 + (uy - 76) * 31) / (19 * 19 + 31 * 31))); // along the tail
    const a = 1 - 0.85 * t;
    return [Math.round(bg[0] + (255 - bg[0]) * a), Math.round(bg[1] + (255 - bg[1]) * a), Math.round(bg[2] + (255 - bg[2]) * a), 255];
  }
  return [...bg, 255];
}
for (const size of [16, 48, 128]) {
  const S = 4, px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let acc = [0, 0, 0, 0];
    for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
      const c = shade((x + (sx + 0.5) / S) / size, (y + (sy + 0.5) / S) / size);
      if (c) { acc[0] += c[0] * c[3]; acc[1] += c[1] * c[3]; acc[2] += c[2] * c[3]; acc[3] += c[3]; }
    }
    const a = acc[3] / (S * S), i = (y * size + x) * 4;
    px[i] = acc[3] ? acc[0] / acc[3] : 0; px[i + 1] = acc[3] ? acc[1] / acc[3] : 0; px[i + 2] = acc[3] ? acc[2] / acc[3] : 0; px[i + 3] = a;
  }
  fs.writeFileSync(path.join(out, 'icon' + size + '.png'), png(size, px));
}
console.log('icons written to', out);
