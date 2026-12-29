import * as THREE from 'three';
import { brushStrokes, STROKE_ROWS } from '../../soar/src/brushstroke';
import { random } from '../../soar/src/world';

/**
 * Make the marks once, then pick up their paint in the coordinate system
 * of each subject. R and G are independent loads of light and warm pigment,
 * B moves a sample along the brush and A holds the raised paint at the tip.
 * Overpainting leaves small islands of the previous colour between bristles.
 */
function layPaint() {
  const side = 512, rand = random(16037);
  const { size, data: dabs } = brushStrokes();
  const pixels = new Uint8ClampedArray(4 * side * side).fill(128);
  const row = size / STROKE_ROWS;
  for (let i = 0; i < 640; i++) {
    const x = side * rand(), y = side * rand();
    const length = (i < 170 ? 88 : 30) * (0.65 + 1.1 * rand());
    const width = length * (0.16 + 0.23 * rand());
    const angle = 0.25 * Math.sin(y * Math.PI * 4 / side) + 0.6 * (rand() - 0.5);
    const c = Math.cos(angle), s = Math.sin(angle);
    const light = 20 + rand() * 216, warm = 18 + rand() * 220;
    const pull = 18 + rand() * 220, load = 0.55 + 0.45 * rand();
    const start = Math.floor(rand() * STROKE_ROWS) * row;
    const bend = (rand() - 0.5) * 0.56;
    const reach = Math.ceil((width * 1.6 + Math.abs(s) * length) * 0.5);
    for (let j = -reach; j <= reach; j++) {
      for (let k = -Math.ceil(length * 0.55); k <= length * 0.55; k++) {
        const u = (c * k + s * j) / length + 0.5;
        if (u < 0 || u >= 1) continue;
        const v = (c * j - s * k) / width + 0.5 + bend * (1 - 4 * (u - 0.5) ** 2);
        if (v < 0 || v >= 1) continue;
        const stamp = 4 * ((start + Math.floor(v * row)) * size + Math.floor(u * size));
        const opacity = load * dabs[stamp] / 255;
        if (!opacity) continue;
        const at = 4 * (((Math.floor(y) + j) & (side - 1)) * side + ((Math.floor(x) + k) & (side - 1)));
        pixels[at] += opacity * (light - pixels[at]);
        pixels[at + 1] += opacity * (warm - pixels[at + 1]);
        pixels[at + 2] += opacity * (pull - pixels[at + 2]);
        pixels[at + 3] += opacity * (72 + dabs[stamp + 1] - pixels[at + 3]);
      }
    }
  }
  // Preserve the mean under the entire mip chain, including the last texel.
  for (let channel = 0; channel < 4; channel++) {
    let sum = 0;
    for (let i = channel; i < pixels.length; i += 4) sum += pixels[i];
    const drift = Math.round(sum / (side * side) - 128);
    for (let i = channel; i < pixels.length; i += 4) pixels[i] -= drift;
  }
  const map = new THREE.DataTexture(new Uint8Array(pixels.buffer), side, side);
  map.name = 'Soar2 · broken colour';
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

let paint: THREE.DataTexture | undefined;
export function pigment() {
  return paint ??= layPaint();
}
