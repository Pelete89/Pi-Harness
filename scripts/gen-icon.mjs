/**
 * Genera src-tauri/icons/icon.png (128x128, RGBA) sin dependencias:
 * marco ámbar + glifo "π" sobre fondo casi negro.
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const W = 128;
const H = 128;
const px = Buffer.alloc(W * H * 4);

// Fondo #0a0a0b
for (let i = 0; i < W * H; i++) {
  px[i * 4] = 10;
  px[i * 4 + 1] = 10;
  px[i * 4 + 2] = 11;
  px[i * 4 + 3] = 255;
}

const set = (x, y, c) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  px[i] = c[0];
  px[i + 1] = c[1];
  px[i + 2] = c[2];
  px[i + 3] = 255;
};
const rect = (x0, y0, x1, y1, c) => {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y, c);
};

const AMBER = [245, 158, 11];
const AMBER_DIM = [180, 83, 9];

// Marco exterior (doble tono)
rect(8, 8, 119, 13, AMBER);
rect(8, 114, 119, 119, AMBER);
rect(8, 8, 13, 119, AMBER);
rect(114, 8, 119, 119, AMBER);
rect(16, 16, 111, 19, AMBER_DIM);
rect(16, 108, 111, 111, AMBER_DIM);

// Glifo π: barra superior + dos patas
rect(34, 44, 93, 56, AMBER);
rect(44, 44, 56, 92, AMBER);
rect(71, 44, 83, 92, AMBER);
// Pata izquierda ligeramente inclinada (estilo π)
for (let i = 0; i < 8; i++) rect(44 - i, 92 + i, 56 - i, 92 + i, AMBER);

// --- Codificación PNG ---
let table;
function crc32(buf) {
  if (!table) {
    table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = 0xffffffff;
  for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // color type RGBA

const raw = Buffer.alloc(H * (W * 4 + 1));
for (let y = 0; y < H; y++) {
  raw[y * (W * 4 + 1)] = 0; // filtro none
  px.copy(raw, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
}
const idat = deflateSync(raw);
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", idat),
  chunk("IEND", Buffer.alloc(0)),
]);

const out = fileURLToPath(new URL("../src-tauri/icons/icon.png", import.meta.url));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, png);
console.log("icono generado:", out, `(${png.length} bytes)`);
