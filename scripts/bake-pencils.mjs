// Bakes scanned pencil marks into the strip sploot's pencil brushes paint with.
//
// Source: "Hand drawn grunge pencil strikethrough lines charcoal underlines
// scribble and strokes" by redgreystock on Magnific (formerly Freepik), free
// licence (attribution required, no redistribution of the source itself):
// https://www.magnific.com/free-vector/hand-drawn-grunge-pencil-strikethrough-lines-charcoal-underlines-scribble-strokes_197876285.htm
// Unzip it and run:  node scripts/bake-pencils.mjs <path to its .jpg> [--sheet out.png]
// Needs ffmpeg/ffprobe on the PATH.
//
// The sheet holds ~40 separate marks on white. Each is found as a connected
// patch of ink and sorted into single lines and scratches (bundles of
// strokes side by side); squiggles are left out. Each is turned to run along
// x and fitted to a 4:1 layer like the other long brushes, keeping its own
// thickness (bundles may stretch 2x across). Ink is how far a pixel is from the
// paper in its darkest channel, so red marks count like black ones.
// --sheet writes a picture of what was found, for checking.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const src = process.argv[2];
if (!src) throw new Error('usage: node scripts/bake-pencils.mjs <sheet.jpg> [--sheet out.png]');
const sheetOut = process.argv.includes('--sheet') ? process.argv[process.argv.indexOf('--sheet') + 1] : null;
const out = new URL('../src/brushes/', import.meta.url).pathname;

const [W, H] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', src])
  .toString().trim().split(',').map(Number);
const rgb = execFileSync('ffmpeg', ['-v', 'error', '-i', src, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 28 });
const ink = new Uint8Array(W * H);
for (let i = 0; i < W * H; i++) {
  const m = Math.min(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
  ink[i] = Math.max(0, Math.min(255, Math.round(((238 - m) / 200) * 255)));
}

// Connected patches of ink, on a 4x coarser grid with each cell spread to
// its neighbours, so a mark's grain holds together but separate marks don't.
const S = 4, w = Math.ceil(W / S), h = Math.ceil(H / S);
const coarse = new Uint8Array(w * h);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (ink[y * W + x] > 60) coarse[((y / S) | 0) * w + ((x / S) | 0)] = 1;
const grown = new Uint8Array(w * h);
const R = 3;
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  if (!coarse[y * w + x]) continue;
  for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) {
    const X = x + i, Y = y + j;
    if (X >= 0 && Y >= 0 && X < w && Y < h) grown[Y * w + X] = 1;
  }
}
const label = new Int32Array(w * h).fill(-1);
const parts = [];
for (let s = 0; s < w * h; s++) {
  if (!grown[s] || label[s] >= 0) continue;
  const id = parts.length, stack = [s];
  let x0 = w, y0 = h, x1 = 0, y1 = 0, n = 0;
  label[s] = id;
  while (stack.length) {
    const p = stack.pop(), x = p % w, y = (p / w) | 0;
    n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    for (const q of [p - 1, p + 1, p - w, p + w]) {
      if (q < 0 || q >= w * h || label[q] >= 0 || !grown[q]) continue;
      if ((q === p - 1 && x === 0) || (q === p + 1 && x === w - 1)) continue;
      label[q] = id; stack.push(q);
    }
  }
  parts.push({ id, x0: x0 * S, y0: y0 * S, x1: Math.min(W - 1, x1 * S + S - 1), y1: Math.min(H - 1, y1 * S + S - 1), n });
}

// What a mark is: straightened along its main axis, each column across it
// is checked for how many separate runs of ink it crosses (strokes side by
// side) and where its ink centre lies. One run in most columns: a single
// line; more: a bundle of strokes (a scratch). A centre that swings back and
// forth well beyond the stroke's own thickness: a squiggle, left out.
function classify(img) {
  const { mx, my, angle } = moments(img);
  const c = Math.cos(angle), s = Math.sin(angle);
  const [u0, u1, v0, v1] = extent(img, c, s, mx, my);
  const runs = [], centres = [], thick = [];
  for (let u = u0 + (u1 - u0) * 0.1; u < u1 - (u1 - u0) * 0.1; u += 6) {
    let n = 0, on = false, gap = 0, m = 0, mv = 0, cnt = 0;
    for (let v = v0 - 4; v <= v1 + 4; v += 1) {
      const a = sample(img, mx + u * c - v * s, my + u * s + v * c);
      if (a > 110) { if (!on && gap > 7) n++; if (!on && n === 0) n = 1; on = true; gap = 0; m += a; mv += a * v; cnt++; }
      else { on = false; gap++; }
    }
    if (!cnt) continue;
    runs.push(n); centres.push(mv / m); thick.push(cnt);
  }
  const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const strokes = med(runs);
  // Swing of the centre around its straight-line trend, against thickness.
  const k = centres.length, xs = centres.map((_, i) => i);
  const xm = (k - 1) / 2, ym = centres.reduce((a, b) => a + b, 0) / k;
  let sxy = 0, sxx = 0;
  xs.forEach((x, i) => { sxy += (x - xm) * (centres[i] - ym); sxx += (x - xm) ** 2; });
  const slope = sxy / sxx;
  let crossings = 0, prev = 0, swing = 0;
  centres.forEach((y, i) => {
    const d = y - (ym + slope * (i - xm));
    swing = Math.max(swing, Math.abs(d));
    const sg = Math.abs(d) > med(thick) * 0.6 ? Math.sign(d) : 0;
    if (sg && prev && sg !== prev) crossings++;
    if (sg) prev = sg;
  });
  const wavy = crossings >= 3;
  return { strokes, wavy, kind: wavy ? 'squiggle' : strokes <= 1 ? 'line' : 'scratch' };
}

// Each mark's own ink (only pixels whose coarse cell is in it), its shape.
const marks = [];
for (const p of parts) {
  const mw = p.x1 - p.x0 + 1, mh = p.y1 - p.y0 + 1;
  if (mw * mh < 4000) continue;  // specks
  const px = new Uint8Array(mw * mh);
  let sum = 0;
  for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
    const X = p.x0 + x, Y = p.y0 + y;
    if (label[((Y / S) | 0) * w + ((X / S) | 0)] !== p.id) continue;
    const a = ink[Y * W + X];
    px[y * mw + x] = a; sum += a;
  }
  const fill = sum / 255 / (mw * mh);
  const aspect = mw / mh;
  marks.push({ ...p, W: mw, H: mh, px, aspect, fill, ...classify({ W: mw, H: mh, px }) });
}
marks.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
// Checked by eye on the --sheet image: where the measure above misreads the
// Magnific sheet, keyed by each mark's top-left corner in it.
const CHECKED = { '3568,392': 'squiggle', '5420,1184': 'scratch' };
for (const m of marks) m.kind = CHECKED[`${m.x0},${m.y0}`] ?? m.kind;
console.log(marks.map((m) => `${m.kind.padEnd(8)} strokes ${m.strokes} ${m.W}x${m.H} aspect ${m.aspect.toFixed(1)} fill ${m.fill.toFixed(2)} at ${m.x0},${m.y0}`).join('\n'));

if (sheetOut) {
  // The sheet in grey, each line boxed dark and each scratch boxed light.
  const s = 4, sw = Math.ceil(W / s), sh = Math.ceil(H / s);
  const img = Buffer.alloc(sw * sh, 255);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) img[y * sw + x] = 255 - ink[y * s * W + x * s];
  for (const m of marks) {
    const v = m.kind === 'line' ? 0 : m.kind === 'scratch' ? 150 : 215;
    for (let x = (m.x0 / s) | 0; x <= (m.x1 / s) | 0; x++) for (const y of [(m.y0 / s) | 0, (m.y1 / s) | 0]) img[y * sw + x] = v;
    for (let y = (m.y0 / s) | 0; y <= (m.y1 / s) | 0; y++) for (const x of [(m.x0 / s) | 0, (m.x1 / s) | 0]) img[y * sw + x] = v;
  }
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${sw}x${sh}`, '-i', '-', sheetOut], { input: img });
}

// --- Baking, as in bake-brushes.mjs: turned along its principal axis,
// scaled to fit a 384x96 layer, faded to clear over the margin.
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
function sample({ W, H, px }, x, y) {
  if (x < 0 || y < 0 || x > W - 1 || y > H - 1) return 0;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const g = (i, j) => px[Math.min(j, H - 1) * W + Math.min(i, W - 1)];
  return (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
}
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
function bake(img, CW, CH, across = 1) {
  const { mx, my, angle } = moments(img);
  const c = Math.cos(angle), s = Math.sin(angle);
  const [u0, u1, v0, v1] = extent(img, c, s, mx, my);
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
  const margin = 4;
  // One scale both ways, so a mark keeps its own thickness: a single line
  // stays a thin line across the layer rather than being blown up to fill it.
  // A bundle (scratch) may stretch up to `across` times across, to fill more
  // of the rectangle it paints.
  const su = Math.max((u1 - u0) / (CW - 2 * margin), (v1 - v0) / (CH - 2 * margin));
  const sv = Math.max(su / across, (v1 - v0) / (CH - 2 * margin));
  const cell = new Uint8Array(CW * CH);
  const SS = 3;
  for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
    let acc = 0;
    for (let j = 0; j < SS; j++) for (let k = 0; k < SS; k++) {
      const u = cu + (x + (k + 0.5) / SS - CW / 2) * su;
      const v = cv + (y + (j + 0.5) / SS - CH / 2) * sv;
      acc += sample(img, mx + u * c - v * s, my + u * s + v * c);
    }
    const e = Math.min(x, y, CW - 1 - x, CH - 1 - y);
    cell[y * CW + x] = Math.round((acc / (SS * SS)) * Math.min(1, Math.max(0, (e - 1) / (margin - 1))));
  }
  return cell;
}

const CW = 384, CH = 96;
const families = { line: marks.filter((m) => m.kind === 'line'), scratch: marks.filter((m) => m.kind === 'scratch') };
const all = [...families.line, ...families.scratch];
const buf = Buffer.alloc(CW * CH * all.length);
all.forEach((m, n) => buf.set(bake(m, CW, CH, m.kind === 'scratch' ? 2 : 1), n * CW * CH));
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${CW}x${CH * all.length}`, '-i', '-', '-compression_level', '100', join(out, 'pencil.png')], { input: buf });
const layoutFile = join(out, 'layout.json');
const layout = JSON.parse(readFileSync(layoutFile, 'utf8'));
layout.pencil = {
  width: CW, height: CH, layers: all.length,
  families: { line: [0, families.line.length], scratch: [families.line.length, families.scratch.length] },
};
writeFileSync(layoutFile, JSON.stringify(layout, null, 2) + '\n');
console.log('pencil', `${CW}x${CH} × ${all.length}`, JSON.stringify(layout.pencil.families));
