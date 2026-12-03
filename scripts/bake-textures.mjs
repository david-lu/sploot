// Bakes the scanned stroke textures (charcoal, noise) into tileable
// threshold maps: grey PNGs whose values are spread evenly over 0–255, so a
// texture at depth d marks about d of the stroke. Dark = marked first.
//
// Charcoal: Léon-Augustin Lhermitte, "The Cider Jug", charcoal on laid paper,
// The Metropolitan Museum of Art, object 364390, CC0 (Open Access):
//   https://images.metmuseum.org/CRDImages/dp/original/DP106881.jpg
// Noise: Christoph Peters, "Free blue noise textures", CC0:
//   https://momentsingraphics.de/BlueNoise.html (Data/256_256/LDR_LLL1_0.png)
//
// Run:  node scripts/bake-textures.mjs <DP106881.jpg> <LDR_LLL1_0.png>
// Needs ffmpeg on the PATH (to decode and encode PNGs).
import { execFileSync } from 'node:child_process';

const [charcoalSrc, noiseSrc] = process.argv.slice(2);
if (!charcoalSrc || !noiseSrc) throw new Error('usage: node scripts/bake-textures.mjs <DP106881.jpg> <LDR_LLL1_0.png>');
const out = new URL('../src/brushes/', import.meta.url).pathname;

const read = (f, vf) => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 26 });
const write = (px, N, f) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${N}x${N}`, '-i', '-', '-vf', 'format=gray', f], { input: px });

// Box blur (radius r, clamped edges) via a summed-area table.
function blur(src, N, r) {
  const sat = new Float64Array((N + 1) * (N + 1));
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++)
    sat[(y + 1) * (N + 1) + x + 1] = src[y * N + x] + sat[y * (N + 1) + x + 1] + sat[(y + 1) * (N + 1) + x] - sat[y * (N + 1) + x];
  const o = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(N, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(N, y + r + 1);
    o[y * N + x] = (sat[y1 * (N + 1) + x1] - sat[y0 * (N + 1) + x1] - sat[y1 * (N + 1) + x0] + sat[y0 * (N + 1) + x0]) / ((x1 - x0) * (y1 - y0));
  }
  return o;
}

// Cross-fades the image with a copy shifted by half a tile; the weight falls
// to 0 at the edges, where the shifted copy wraps seamlessly. The source is
// zero-mean, so dividing by the blend's spread keeps the mid-fade areas as
// contrasty as the rest instead of a greyer average of the two.
function tile(src, N) {
  const o = new Float32Array(N * N), h = N / 2;
  const tri = (i) => 1 - Math.abs((i + 0.5) / h - 1);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const w = tri(x) * tri(y);
    o[y * N + x] = (w * src[y * N + x] + (1 - w) * src[((y + h) % N) * N + (x + h) % N]) / Math.hypot(w, 1 - w);
  }
  return o;
}

// Histogram equalisation: each pixel becomes its rank.
function equalise(src) {
  const n = src.length, order = Array.from({ length: n }, (_, i) => i).sort((a, b) => src[a] - src[b]);
  const o = new Uint8Array(n);
  order.forEach((p, r) => { o[p] = Math.floor(((r + 0.5) / n) * 256); });
  return o;
}

// Charcoal: a square of hatching from the background, its broad shading
// taken out so only the marks and the paper grain are left.
{
  const C = 1000, N = 512;
  const px = Float32Array.from(read(charcoalSrc, `crop=${C}:${C}:230:270,format=gray`));
  const low = blur(px, C, 60);
  const hp = px.map((v, i) => v - low[i]);
  const t = tile(hp, C);
  // Back to 8 bits to scale down with ffmpeg, then equalise at final size.
  const lo = t.reduce((a, v) => Math.min(a, v), Infinity), hi = t.reduce((a, v) => Math.max(a, v), -Infinity);
  const bytes = Uint8Array.from(t, (v) => Math.round(((v - lo) / (hi - lo)) * 255));
  const small = execFileSync('ffmpeg', ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${C}x${C}`, '-i', '-', '-vf', `scale=${N}:${N}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { input: bytes, maxBuffer: 1 << 26 });
  write(equalise(Float32Array.from(small)), N, out + 'charcoal.png');
}

// Noise: already tileable and evenly spread; only made single-channel.
{
  const N = 256;
  write(equalise(Float32Array.from(read(noiseSrc, 'format=gray'))), N, out + 'noise.png');
}
console.log('wrote charcoal.png, noise.png');
