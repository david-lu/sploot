// Bakes brush-stroke scans into the texture strips sploot paints with.
//
// Source: "~100 grunge brushstrokes and splatters" by Dino0040, CC0,
// https://opengameart.org/content/100-grunge-brushstrokes-and-splatters-set
// Unzip it and run:  node scripts/bake-brushes.mjs <path>/grunge_brushes/increased_opacity
// Needs ffmpeg/ffprobe on the PATH (to decode and encode PNGs).
//
// Each scan's alpha becomes one layer: long strokes are turned so they run
// along x and fitted to a 4:1 layer, round dabs are centred in a square one.
// Layers are stacked vertically into one grey PNG per strip, and
// layout.json records each family's first layer and count.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/bake-brushes.mjs <increased_opacity dir>');
const out = new URL('../src/brushes/', import.meta.url).pathname;

// Scans picked per family (file numbers), in layer order.
const LONG = { oil: [3, 9, 26, 27, 28, 39, 43, 22], sweep: [1, 10, 11, 36, 5], dry: [2, 6, 8, 12, 23, 35, 7] };
const ROUND = { dab: [44, 45, 46, 47, 24, 37], splatter: [79, 81, 85, 86, 92, 50, 51, 59] };

function load(i) {
  const f = join(dir, `brush${String(i).padStart(3, '0')}.png`);
  const [w, h] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f])
    .toString().trim().split(',').map(Number);
  const s = Math.min(1, 1024 / Math.max(w, h));
  const W = Math.round(w * s), H = Math.round(h * s);
  const px = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `alphaextract,scale=${W}:${H}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 26 });
  return { W, H, px };
}

// Ink-weighted centre and principal axis.
function moments({ W, H, px }) {
  let m = 0, mx = 0, my = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const a = px[y * W + x] / 255; m += a; mx += a * x; my += a * y; }
  mx /= m; my /= m;
  let xx = 0, yy = 0, xy = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = px[y * W + x] / 255, dx = x - mx, dy = y - my;
    xx += a * dx * dx; yy += a * dy * dy; xy += a * dx * dy;
  }
  return { mx, my, angle: 0.5 * Math.atan2(2 * xy, xx - yy) };
}

const sample = ({ W, H, px }, x, y) => {
  if (x < 0 || y < 0 || x > W - 1 || y > H - 1) return 0;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const g = (i, j) => px[Math.min(j, H - 1) * W + Math.min(i, W - 1)];
  return (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
};

// Extent of the ink along the (rotated) axes, ignoring the outer 0.4% of it
// on each side so stray specks don't shrink the stroke.
function extent(img, c, s, mx, my) {
  const us = [], vs = [];
  for (let y = 0; y < img.H; y += 2) for (let x = 0; x < img.W; x += 2) {
    const a = img.px[y * img.W + x];
    if (a < 40) continue;
    const dx = x - mx, dy = y - my;
    const n = Math.round(a / 64);
    for (let k = 0; k < n; k++) { us.push(dx * c + dy * s); vs.push(-dx * s + dy * c); }
  }
  const q = (arr, t) => { arr.sort((a, b) => a - b); return arr[Math.floor(t * (arr.length - 1))]; };
  return [q(us, 0.004), q(us, 0.996), q(vs, 0.004), q(vs, 0.996)];
}

function bake(i, CW, CH, turn) {
  const img = load(i);
  const { mx, my, angle } = moments(img);
  const a = turn ? angle : 0;
  const c = Math.cos(a), s = Math.sin(a);
  const [u0, u1, v0, v1] = extent(img, c, s, mx, my);
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
  // Round dabs keep their proportions; long strokes are stretched to fill.
  const margin = 4;
  let su = (u1 - u0) / (CW - 2 * margin), sv = (v1 - v0) / (CH - 2 * margin);
  if (!turn) su = sv = Math.max(su, sv);
  const cell = new Uint8Array(CW * CH);
  const SS = 3;
  for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
    let acc = 0;
    for (let j = 0; j < SS; j++) for (let k = 0; k < SS; k++) {
      const u = cu + (x + (k + 0.5) / SS - CW / 2) * su;
      const v = cv + (y + (j + 0.5) / SS - CH / 2) * sv;
      acc += sample(img, mx + u * c - v * s, my + u * s + v * c);
    }
    // Fade to nothing over the margin so the quad's border is always clear.
    const e = Math.min(x, y, CW - 1 - x, CH - 1 - y);
    cell[y * CW + x] = Math.round((acc / (SS * SS)) * Math.min(1, Math.max(0, (e - 1) / (margin - 1))));
  }
  return cell;
}

function strip(name, families, CW, CH, turn) {
  const ids = Object.values(families).flat();
  const buf = Buffer.alloc(CW * CH * ids.length);
  ids.forEach((id, n) => buf.set(bake(id, CW, CH, turn), n * CW * CH));
  const file = join(out, `${name}.png`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${CW}x${CH * ids.length}`, '-i', '-', '-compression_level', '100', file], { input: buf });
  let first = 0;
  const layout = Object.fromEntries(Object.entries(families).map(([k, v]) => { const r = [first, v.length]; first += v.length; return [k, r]; }));
  console.log(name, `${CW}x${CH} × ${ids.length}`, JSON.stringify(layout));
  return { width: CW, height: CH, layers: ids.length, families: layout };
}

const layout = { long: strip('long', LONG, 384, 96, true), round: strip('round', ROUND, 192, 192, false) };
writeFileSync(join(out, 'layout.json'), JSON.stringify(layout, null, 2) + '\n');
