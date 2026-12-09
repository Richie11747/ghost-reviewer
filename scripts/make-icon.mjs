// Generates .claude-plugin/icon.png (512x512) without dependencies: a friendly ghost on a purple tile.
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const N = 512;
const px = Buffer.alloc(N * N * 4);
const set = (x, y, [r, g, b, a = 255]) => { const i = (y * N + x) * 4; px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a; };
const bg = [91, 63, 214], ghost = [250, 250, 255], eye = [40, 30, 80], blush = [255, 170, 200];
for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
  // rounded-square tile
  const r = 96, cx = Math.min(Math.max(x, r), N - 1 - r), cy = Math.min(Math.max(y, r), N - 1 - r);
  if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) { set(x, y, [0, 0, 0, 0]); continue; }
  let c = bg;
  // ghost body: half-disc head + rectangle + wavy hem
  const hx = 256, hy = 220, hr = 130;
  const inHead = (x - hx) ** 2 + (y - hy) ** 2 <= hr * hr && y <= hy;
  const hem = 400 + 18 * Math.sin(((x - (hx - hr)) / (2 * hr)) * Math.PI * 6);
  const inBody = x >= hx - hr && x <= hx + hr && y >= hy && y <= hem;
  if (inHead || inBody) c = ghost;
  // eyes and blush
  if ((x - 210) ** 2 / 400 + (y - 225) ** 2 / 900 <= 1 || (x - 302) ** 2 / 400 + (y - 225) ** 2 / 900 <= 1) c = eye;
  if ((x - 180) ** 2 + (y - 275) ** 2 <= 220 || (x - 332) ** 2 + (y - 275) ** 2 <= 220) c = blush;
  set(x, y, c);
}
const raw = Buffer.alloc((N * 4 + 1) * N);
for (let y = 0; y < N; y++) { raw[y * (N * 4 + 1)] = 0; px.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4); }
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6;
writeFileSync(".claude-plugin/icon.png", Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]));
console.log("wrote .claude-plugin/icon.png");
