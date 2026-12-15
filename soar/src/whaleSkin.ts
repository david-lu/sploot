import * as THREE from 'three';
import { charcoalMaterial } from './charcoal';
import { random } from './world';

export function whaleMaterial(map: THREE.Texture) {
  return charcoalMaterial(new THREE.MeshLambertMaterial({ map, vertexColors: true }), { kind: 'whale' });
}

/** One flank from nose to tail stock, with a strip below for the fins.
 * Paint once in the bind pose so the dappling follows the skin as it swims. */
export function whaleSkin() {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(canvas.width / 1000, canvas.height / 500);
  const ink = '#302e32', sand = '#d5c3a4', cream = '#e5e0d3';
  function shape(colour: string, path: string) {
    ctx.fillStyle = colour;
    ctx.fill(new Path2D(path));
  }
  function spot(colour: string, x: number, y: number, rx: number, ry = rx) {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, 2 * Math.PI);
    ctx.fill();
  }

  const mantle = ctx.createLinearGradient(0, 0, 0, 320);
  mantle.addColorStop(0, '#7b7e80');
  mantle.addColorStop(.28, '#555961');
  mantle.addColorStop(.56, '#494b52');
  mantle.addColorStop(.66, '#67666a');
  mantle.addColorStop(.84, '#bcbab3');
  mantle.addColorStop(1, cream);
  ctx.fillStyle = mantle;
  ctx.fillRect(0, 0, 1000, 405);

  // Sweep overlapping washes from the brow along the back and follow
  // the turn of the big muscles beneath the skin.
  shape('#62656a', 'M0 136 Q96 163 192 164 C320 168 409 36 584 100 C418 62 338 210 153 185 L0 176Z');
  shape('#868785', 'M281 151 Q448 17 611 107 C419 42 382 147 281 151');
  shape('#585d64', 'M329 141 C470 91 462 54 649 117 S870 129 1000 57 L1000 227 H762 Q621 218 512 166 Q426 137 329 141');
  shape('#818583', 'M337 152 C488 48 578 186 727 168 S858 137 1000 76 V400 H437Z');
  shape('#a8aaa5', 'M404 188 C470 104 611 230 794 170 Q582 209 482 172 C541 226 839 208 1000 123 V400 H404Z');
  shape('#ded9cb', 'M0 230 Q145 218 289 232 C406 281 421 151 572 208 S792 307 1000 206 V405 H0Z');
  shape('#c7bfb2', 'M0 228 Q213 216 306 232 C354 241 365 262 445 233 Q312 283 205 241 L0 249Z');
  shape('#999487', 'M0 215 Q88 215 207 219 C286 221 284 236 336 227 Q292 250 246 234 L0 233Z');

  // Roll the lip around the nose and tuck the hinge underneath the eye.
  shape('#454348', 'M0 190 C84 183 228 213 282 173 L370 152 Q301 199 254 216 Q143 231 0 218Z');
  shape('#aa9d86', 'M0 183 C78 179 176 207 250 183 Q196 202 0 191Z');
  shape(ink, 'M0 197 Q132 192 197 199 Q278 203 312 166 Q296 221 180 208 L0 204Z');
  shape('#26262b', 'M187 168 Q270 191 342 144 Q271 223 187 168');
  shape('#bba783', 'M225 171 Q272 142 352 150 Q299 151 272 168 Q253 166 225 171');
  shape('#d7d0bc', 'M0 218 Q89 212 243 224 Q105 218 0 229Z');

  // Broken silver dappling and thin ochre lines like the edges of clouds.
  const rnd = random(417);
  for (let i = 0; i < 740; i++) {
    const x = 19 + 970 * rnd();
    const y = 109 + 38 * Math.sin(x * .011) + 111 * (rnd() + rnd() - 1);
    if (y < 6 || y > (x < 330 ? 152 : 203)) continue;
    const r = .56 + 3.15 * rnd() ** 5;
    spot(rnd() < .24 ? cream : '#acb1ad', x, y, r, r * (1 + (x / 670) ** 3));
  }
  shape(sand, 'M53 128 Q134 152 203 123 Q151 158 53 128 M312 115 Q451 14 577 94 Q448 26 312 115 M472 143 Q590 106 669 185 Q581 117 472 143 M684 117 Q827 168 956 80 Q853 169 684 117');
  shape('#c7b693', 'M92 80 Q145 130 241 110 Q149 122 92 80 M369 114 Q456 65 506 84 Q462 70 369 114 M652 200 Q792 235 921 169 Q841 232 652 200');

  // The span of each fin fills the strip below the belly. Dark shoulders,
  // irregular ivory leading edges and long sweeps following the blade.
  ctx.fillStyle = '#54575b';
  ctx.fillRect(0, 400, 1000, 100);
  shape('#959999', 'M0 409 H1000 V500 H131 Q377 463 752 450 Q427 414 0 428Z');
  shape(cream, 'M0 400 H1000 V500 H467 Q718 489 856 437 Q465 481 266 456 Q457 454 642 428 Q441 414 0 413Z');
  shape(sand, 'M0 400 H1000 V424 Q932 409 770 411 H0Z M50 477 Q422 493 707 463 Q371 509 50 477');
  for (let i = 0; i < 100; i++) {
    const x = 60 + 630 * rnd(), y = 426 + rnd() * 48;
    spot(rnd() < .5 ? cream : '#a9aba9', x, y, 2 + 9 * rnd(), .8 + 2 * rnd());
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}
