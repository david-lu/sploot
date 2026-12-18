import * as THREE from 'three';
import { FORE_ROOT } from './mounting';
import { RIDER_DROP, RIDER_Z, TAIL_KICK, TAIL_SWEEP, tailSway } from './walrus';

const { sin, cos, PI } = Math;
const { lerp, smoothstep } = THREE.MathUtils;
const bell = (x: number, width: number) => Math.exp(-((x / width) ** 2));
const hide = new THREE.Color(0x835e50), russet = new THREE.Color(0x513b38), cocoa = new THREE.Color(0x3e2b2a);
const copper = new THREE.Color(0xa37054), bib = new THREE.Color(0xb98b6a), muzzle = new THREE.Color(0xb28567);
const ink = new THREE.Color(0x17161b), ivory = new THREE.Color(0xffefc7);

export const rearRoot = new THREE.Vector3(0.16, -1.24, -1.18);
export const foreRoot = new THREE.Vector3(FORE_ROOT[0], FORE_ROOT[1] - RIDER_DROP, FORE_ROOT[2] + RIDER_Z);
export const spread = (hind: boolean) => hind ? 0.5 : 1.24;
export const span = (hind: boolean) => hind ? 1 : 1.37;

// Depth, half width, crown and underside in metres. The rider's hand,
// seat and tail contacts use these sections, including during the stroke.
const profile = [
  [-1.54,0.001,-1.27,-1.272], [-1.44,0.238,-1.084,-1.46], [-1.25,0.354,-0.991,-1.565],
  [-1.0,0.48,-0.82,-1.704], [-0.765,0.635,-0.595,-1.85], [-0.45,0.79,-0.36,-1.994],
  [-0.08,0.88,-0.247,-2.068], [0.19,0.878,-0.21,-2.073], [0.47,0.85,-0.214,-2.04],
  [0.64,0.821,-0.17,-1.969], [0.8,0.79,-0.14,-1.875], [0.94,0.738,-0.133,-1.789],
  [1.12,0.65,-0.154,-1.668], [1.31,0.548,-0.218,-1.545], [1.45,0.48,-0.315,-1.385],
  [1.55,0.45,-0.413,-1.215], [1.656,0.451,-0.504,-1.098], [1.764,0.411,-0.557,-1.018],
  [1.85,0.322,-0.615,-0.969], [1.899,0.218,-0.684,-0.938], [1.925,0.002,-0.81,-0.815],
];

const ridge = new THREE.CatmullRomCurve3(profile.map(([z,r,y]) => new THREE.Vector3(r,y,z)), false, 'catmullrom');
const jaw = new THREE.CatmullRomCurve3(profile.map(([,,,y]) => new THREE.Vector3(0,y,0)), false, 'catmullrom');

// The original 184 by 80 loft, split at the centre line. Each opening
// is specified in ring and half-ring coordinates on that surface.
const heel = { i: 10, j: 21, w: 8, h: 7, blend: 14 };
const shoulder = { i: 84, j: 21, w: 15, h: 5, blend: 14 };
const eye = { i: 129, j: 14, w: 10, h: 4, blend: 6 };
const canine = { i: 161, j: 30, w: 13, h: 7, blend: 6 };
const nostril = { i: 166, j: 4, w: 9, h: 3, blend: 3 };
const holes = [heel, shoulder, eye, canine, nostril];

// Carry the throat up to a full lower lip, then double back inside
// the mouth before reaching the upper lip. Ring, height, depth.
const jawLine = [
  [120,-1.545,1.31], [131,-1.38,1.47], [143,-1.228,1.605],
  [153,-1.155,1.736], [158,-1.111,1.81], [161,-1.065,1.85],
  [163,-1.032,1.84], [166,-1.008,1.758], [167,-.998,1.744],
  [169,-.984,1.754], [172,-.969,1.873], [175,-.941,1.906],
  [179,-.886,1.906], [184,-.81,1.925],
];
const chin = new THREE.CubicInterpolant(new Float32Array(jawLine.map(r => r[0])),
  new Float32Array(jawLine.flatMap(r => r.slice(1))), 2);
const lipColour = new THREE.Color(0x815741);
export const headPivot = new THREE.Vector3(0, -.23, 1.06);
const headScale = .76;

function roundLip(p: THREE.Vector3, weight: number) {
  // Round the front and underside of each pad around the same centre.
  const x = Math.abs(p.x), dx = x - .246, dy = p.y + .921, dz = p.z - 1.833;
  const radius = Math.max(.001, Math.hypot(dx, dy, dz));
  const depth = .345 - radius;
  const lift = .5 * (depth + Math.hypot(depth, .068)) / radius * weight
    * smoothstep(dz, -.044, .082) * smoothstep(p.y, -1.26, -1.135);
  const edge = smoothstep(p.z, 1.67, 1.9) * smoothstep(p.y, -1.24, -1.09) * weight;
  const part = bell(x, .102);
  p.x += Math.sign(p.x) * dx * lift * smoothstep(x, .035, .235) * .91;
  p.y += dy * lift * (1 - .22 * smoothstep(dy, 0, .18))
    + (.05 * part - .075 * bell(dx - .055, .17)) * edge * smoothstep(-dy, .02, .13);
  p.z += dz * lift - .063 * part * edge;
  // Roll the underside back over the gum, leaving the chin behind it untouched.
  p.z -= .082 * smoothstep(-p.y, .98, 1.21) * smoothstep(p.z, 1.93, 2.1);
}

function trunk(i: number, j: number, side: number) {
  const t = i / 184, a = PI * j / 40;
  const { x: width, y: top, z } = ridge.getPoint(t), bottom = jaw.getPoint(t).y;
  const c = cos(a), s = sin(a), neck = smoothstep(z, .58, 1.33), lip = smoothstep(z, 1.51, 1.85);
  const edge = z - .105 * c + .025 * sin(5 * a * side + z * 3);
  // Taper the folds out across the lower flanks so the belly stays round.
  const crease = .75 * (bell(edge - .58, .066) + bell(edge - .81, .058) + bell(edge - 1.02, .05)
    + .48 * bell(edge + .86, .067) + .56 * bell(edge + 1.03, .054))
    * smoothstep(c, -.6, .12) * (1 - smoothstep(c, .4, .96));
  const flank = c - .12 * sin(4 * z + side * s) + .19 * z * z;
  const light = -c + .38 * smoothstep(z, .2, 1.45) + .03 * sin(9 * z + 3 * c);
  const coat = hide.clone().lerp(russet, .34 * c * c + .55 * crease)
    .lerp(copper, .56 * Math.exp(-17 * (flank - .24) ** 2))
    .lerp(bib, smoothstep(light, .2, 1.03) * (.86 - .45 * crease));
  const sag = 1 - .046 * crease;
  const arc = (v: number) => Math.sign(v) * Math.abs(v) ** (1 - .28 * lip);
  const y = bottom + (top - bottom) * (.5 + .5 * arc(c) * sag);
  const socket = bell(z - 1.445, .116) * bell(y + .52, .078);
  const brow = .325 * bell(z - .94, .31) * smoothstep(c, .15, .7) * c;
  const taper = (.08 + .28 * smoothstep(z, -.36, .47)) * smoothstep(c, -.08, .76) * (1 - neck) + brow * neck;
  const x = (width - .046 * socket) * arc(s) * sag * (1 - taper);
  const groove = bell(x, .07) * lip;
  coat.lerp(hide, neck).lerp(muzzle, lip * (1 - smoothstep(y, -.76, -.51)));
  coat.lerp(russet, Math.min(1, socket + groove * .23 + neck * smoothstep(-y, .96, 1.13) * .64));
  const p = new THREE.Vector3(side * x, y, z - groove * .012);
  if (i > 120 && j > 23) {
    const blend = smoothstep(j, 23, 36) * smoothstep(i, 120, 142) * (1 - smoothstep(i, 175, 184));
    const [height, depth] = chin.evaluate(i);
    const lower = 1 - smoothstep(i, 162, 170);
    p.y = lerp(p.y, height - .50 * x * x, blend);
    p.z = lerp(p.z, depth - (.8 + .8 * lower) * x * x, blend);
    coat.lerp(lipColour, blend * lower * smoothstep(i, 144, 160))
      .lerp(ink, smoothstep(i, 162, 165) * (1 - smoothstep(i, 171, 174)) * smoothstep(j, 25, 33));
  }
  const cheek = smoothstep(p.z, 1.12, 1.76) * (1 - smoothstep(p.y, -.89, -.47));
  if (cheek) {
    p.x *= 1 + .275 * cheek * (1 - .6 * smoothstep(p.y, -.93, -.58));
    p.z += .05 * cheek;
    p.y += .2 * Math.max(-.62, p.y + .58) * cheek;
    roundLip(p, cheek);
  }
  const scale = 1 - (1 - headScale) * neck;
  p.sub(headPivot).multiplyScalar(scale).add(headPivot);
  // Keep the crest under her palms steady through a nod. Spread the
  // bend over the breast so the throat doesn't buckle as he tucks.
  const nod = lerp(neck, smoothstep(z, .74, 1.35), smoothstep(c, .66, .98));
  const throat = smoothstep(-y, .65, 1.06);
  return { p, coat, neck: lerp(nod, smoothstep(z, .32, 1.63), throat) };
}

// One indexed surface. Leave openings in each cheek and flank, then
// carry their boundary vertices into the eyes, gums and moving limbs.
export function walrusGeometry() {
  const xyz: number[] = [], rgb: number[] = [], indices: number[] = [];
  const joints: number[] = [], weights: number[] = [];
  const blink = new Map<number, THREE.Vector3>();
  const soften = new Map<number, number>();
  const seam = new Map<number, number>();
  const point = (id: number) => new THREE.Vector3().fromArray(xyz, 3 * id);
  const paint = (id: number) => new THREE.Color().fromArray(rgb, 3 * id);

  for (const side of [-1, 1]) {
    // The first two joints are the spine and skull. Each limb adds its
    // root and wrist in the same order as the skeleton in WalrusView.
    function vertex(p: THREE.Vector3, col: THREE.Color, bone = 1, weight = 1, neck = 0) {
      const id = xyz.length / 3;
      xyz.push(p.x, p.y, p.z);
      rgb.push(col.r, col.g, col.b);
      joints.push(0, bone, 1, 0);
      weights.push((1 - weight) * (1 - neck), weight, (1 - weight) * neck, 0);
      return id;
    }

    function quad(a: number, b: number, c: number, d: number) {
      if (a !== b && a !== d) side > 0 ? indices.push(a, b, d) : indices.push(a, d, b);
      if (c !== d && b !== c) side > 0 ? indices.push(b, c, d) : indices.push(b, d, c);
    }

    function join(prev: number[], next: number[], edge?: number[]) {
      for (let i = 0; i < prev.length; i++) {
        const j = (i + 1) % prev.length;
        // At the thin ends of the webs, point the diagonal towards the
        // outer corner so both surfaces keep their outward normals.
        if (edge && Math.abs(cos(edge[j])) > Math.abs(cos(edge[i]))) {
          quad(prev[j], next[j], next[i], prev[i]);
        } else quad(prev[i], prev[j], next[j], next[i]);
      }
    }

    const rows: number[][] = [];
    for (let i = 0; i <= 184; i++) {
      const row: number[] = rows[i] = [];
      for (let j = 0; j <= 40; j++) {
        if (holes.some(o => Math.abs(o.i - i) < o.w && Math.abs(o.j - j) < o.h)) continue;
        // A single pole at the tail and a shared centre line all the way
        // from the spine down the face to the underside.
        const key = i === 0 || i === 184 ? i * 41 : j === 0 || j === 40 ? i * 41 + j : -1;
        if (key >= 0 && seam.has(key)) row[j] = seam.get(key)!;
        else {
          const { p, coat, neck } = trunk(i, j, side);
          row[j] = vertex(p, coat, 1, neck);
          if (key >= 0) seam.set(key, row[j]);
          for (const hole of holes) {
            const gap = Math.max(Math.abs(hole.i - i) - hole.w, Math.abs(hole.j - j) - hole.h);
            const band = hole === shoulder || hole === heel ? 8 : 5;
            if (gap < band) soften.set(row[j], 1 - smoothstep(gap, 0, band));
          }
          // Blend the pads into the nose and cheeks, preserving the lower lip.
          if (i > 115) {
            const pad = smoothstep(i, 115, 155) * (1 - smoothstep(j, 28, 39) * (1 - smoothstep(i, 171, 178)));
            soften.set(row[j], Math.max(soften.get(row[j]) ?? 0, pad));
          }
        }
        if (i && j && rows[i - 1][j - 1] !== undefined && rows[i - 1][j] !== undefined && row[j - 1] !== undefined) {
          quad(rows[i - 1][j - 1], row[j - 1], row[j], rows[i - 1][j]);
        }
      }
    }

    // Walk the rim in grid order and ease the opening into an ellipse.
    // The last ring closes at a pole or along the edge of the web.
    function patch(hole: (typeof holes)[number], count: number,
      sample: (k: number, a: number, root: number) => number, pole = true) {
      const { i, j, w, h } = hole;
      const rim: number[] = [], angles: number[] = [];
      function edge(x: number, y: number) {
        rim.push(rows[i + x][j + y]);
        angles.push(Math.atan2(y / h, x / w));
      }
      for (let x = -w; x < w; x++) edge(x, -h);
      for (let y = -h; y < h; y++) edge(w, y);
      for (let x = w; x > -w; x--) edge(x, h);
      for (let y = h; y > -h; y--) edge(-w, y);
      let prev = rim;
      for (let k = 1; k <= count; k++) {
        const next: number[] = [];
        for (let n = 0; n < rim.length; n++) {
          next[n] = pole && k === count && n ? next[0] : sample(k, angles[n], rim[n]);
          if (k < hole.blend) soften.set(next[n], 1 - smoothstep(k, 1, hole.blend));
        }
        join(prev, next, !pole && k === count ? angles : undefined);
        prev = next;
      }
    }

    const skull = (x: number, y: number, z: number) => new THREE.Vector3(side * x, y, z)
      .sub(headPivot).multiplyScalar(headScale).add(headPivot);

    // From the cheek over the brow, down the lid margin and across the
    // cornea. A blink brings both edges of the socket to the same crease.
    const amber = new THREE.Color(0xb16a35), glint = new THREE.Color(0xfffcf1);
    const orbital = [
      // radius, relief, amount of cheek retained
      [1.93,.001,.68], [1.71,.002,.34], [1.51,.007,.14], [1.32,.011,.04],
      [1.16,.009,0], [1.07,.006,0], [1.02,.001,0], [1,-.001,0],
    ];
    const normal = new THREE.Vector3(side * .692, .335, .64).normalize();
    const horizontal = new THREE.Vector3(-side * .68, .05, .73).projectOnPlane(normal).normalize();
    const up = new THREE.Vector3().crossVectors(horizontal, normal).multiplyScalar(side);
    // Scale the open eye and the closed lid together around the same centre.
    for (const axis of [horizontal, up, normal]) axis.multiplyScalar(.8);
    patch(eye, 26, (k, a, root) => {
      const [r, relief, blend] = orbital[k - 1] ?? [1 - (k - 8) / 18, 0, 0];
      const u = r * cos(a), v = r * sin(a);
      const lid = k <= 8;
      const bulge = lid ? relief * (1 - .38 * sin(a)) : -.001 + .025 * (1 - r * r);
      const base = skull(.391, -.525, 1.46);
      base.addScaledVector(horizontal, u * .061).addScaledVector(up, -.0027 * u * u);
      // Keep the top round and lift the lower lid into a gentle arc.
      const height = -.059 * v + .006 * Math.max(v, 0) ** 2;
      const p = base.clone().addScaledVector(normal, bulge).addScaledVector(up, height).lerp(point(root), blend);
      let colour: THREE.Color;
      if (lid) {
        colour = paint(root).lerp(russet, .67).lerp(copper, .34 * bell(r - 1.27, .12))
          .lerp(ink, 1 - smoothstep(r, 1.02, 1.17)).lerp(paint(root), smoothstep(r, 1.26, 1.93));
        const corner = smoothstep(-u, .25, 1.25);
        colour.lerp(cocoa, bell(r - 1.51, .135) * (.45 + .36 * corner));
      } else {
        const iris = Math.hypot(u - .1, v);
        colour = ink.clone().lerp(amber, smoothstep(iris, .63, .75) * (1 - smoothstep(iris, .8, .94))
          * (.18 + .18 * v + .012 * sin(a * 24)));
        const shine = Math.hypot(u - .24, v + .36);
        colour.lerp(glint, 1 - smoothstep(shine, .137, .235));
        colour.lerp(glint, .62 * bell(Math.hypot(u + .29, v - .23), .095));
      }
      const id = vertex(p, colour);
      const closed = base.addScaledVector(normal, lid ? relief : 0)
        .addScaledVector(up, .002 * (1 - u * u) - .0008 * v).lerp(point(root), blend);
      blink.set(id, closed.sub(p).multiplyScalar(1 - smoothstep(r, 1, 1.6)));
      return id;
    });

    // The outer rim of each nostril rises gently, then turns back into
    // the nose. A slight slant gives the pair their characteristic V.
    patch(nostril, 11, (k, a, root) => {
      const t = k / 11, blend = 1 - smoothstep(k, 0, 4);
      const r = (1 - t) * 1.42;
      const x = .052 * r * sin(a), down = .031 * r * cos(a) + .39 * x;
      const z = 1.88 - .18 * x + .68 * down + .022 * bell(t - .29, .19) - .056 * smoothstep(t, .38, .86);
      const p = skull(.092 + x, -.631 - down, z);
      const col = russet.clone().lerp(lipColour, .45 * bell(t - .3, .11))
        .lerp(ink, smoothstep(t, .29, .48)).lerp(paint(root), blend);
      return vertex(p.lerp(point(root), blend), col);
    });

    // Roll the upper lip over the root and back into the mouth. The
    // lower jaw stays behind the tusk as it projects out past the chin.
    const gum = [
      // radius, distance along the tusk, amount of cheek retained
      [.161, 0, .72], [.154, .013, .36], [.145, .03, .12],
      [.134, .044, .04], [.122, .043, .01], [.115, .031, 0],
      [.112, .007, 0], [.11, -.006, 0], [.106, -.009, 0], [.103, -.006, 0],
    ];
    // A circular sweep canted out from the face. Start the curve inside
    // the gum and bring the tip back towards the muzzle.
    const arc = (angle: number) => new THREE.Vector3(-.174 * cos(angle), -.4 * sin(angle), -.36 * cos(angle));
    const pivot = new THREE.Vector3(.44, -1.194, 2.23);
    const honey = new THREE.Color(0xa67547), tip = new THREE.Color(0xf9e1af);
    const segments = 42;
    patch(canine, gum.length + 1 + segments, (k, a, root) => {
      const t = Math.max(0, (k - gum.length - 1) / segments);
      const angle = lerp(-.32, PI + .44, t);
      const centre = arc(angle).add(pivot);
      // The lip faces forward and rolls down to meet the tooth.
      const tilt = lerp(.48, angle, smoothstep(k, 2, gum.length));
      const tangent = arc(tilt + PI / 2).normalize();
      const across = new THREE.Vector3(1,0,0).projectOnPlane(tangent).normalize();
      const out = new THREE.Vector3().crossVectors(tangent, across);
      const [radius, offset, blend] = gum[k - 1] ?? [.102 * (1 - t) ** .68, 0, 0];
      const u = sin(a + .24), v = cos(a + .24);
      const upper = smoothstep(v - .07 * u, -.1, .97);
      centre.addScaledVector(tangent, offset * upper)
        .addScaledVector(across, -u * radius * .88).addScaledVector(out, v * radius);
      if (k < canine.blend) {
        // Wrap the outer cheek around the root and lift the corner of the lip.
        const edge = 1 - smoothstep(k, 1, canine.blend);
        centre.x += edge * .057 * smoothstep(-u, -.45, .98);
        centre.y += edge * .04 * smoothstep(-v, 0, .85);
        roundLip(centre, upper * edge);
      }
      const p = skull(centre.x, centre.y, centre.z);
      if (k <= gum.length) {
        const lower = smoothstep(-v, .26, .85);
        const shade = smoothstep(k, 2.1 * upper + 3 * lower - .8, 1.2 + 5 * upper + 5 * lower);
        const lip = lipColour.clone().lerp(muzzle, upper * .84).lerp(paint(root), blend);
        return vertex(p.lerp(point(root), blend), lip.lerp(ink, shade));
      }
      const tooth = honey.clone().lerp(ivory, smoothstep(t, 0, .29)).lerp(tip, t * t);
      tooth.multiplyScalar(.966 + .025 * sin(a * 11 + t * 2) + .019 * cos(t * 94));
      return vertex(p, tooth);
    });

    for (const hind of [false, true]) {
      const bone = (side < 0 ? 2 : 6) + (hind ? 2 : 0);
      const hinge = hind ? rearRoot : foreRoot;
      const yaw = -side * spread(hind);
      const dark = new THREE.Color(0x392d2c);
      // On the last ring the top and bottom meet at the same toe edge.
      const edge = new Map<number, number>();
      patch(hind ? heel : shoulder, 28, (k, a, root) => {
        // Roll from the flank onto the upper arm before handing the
        // weight to the wrist. Leave a broad, flat web between the toes.
        const joint = Math.min(k / 9, 1);
        const u = Math.max(0, (k - 9) / 19);
        const length = lerp(hind ? .4 : .32, 1, sin(u * PI * .46) / sin(PI * .46));
        const across = cos(a), end = smoothstep(length, .45, .91);
        const key = Math.round(across * 1e6);
        if (k === 28 && edge.has(key)) return edge.get(key)!;
        const digits = .5 - .5 * cos(across * 5 * PI);
        const width = (hind ? .38 : .46) * Math.sqrt(length) * (.82 + .18 * sin(length * PI));
        const thick = 2 * Math.sqrt(length * (1 - length)) * (.215 - .154 * length - .024 * digits * end);
        const cut = (digits * .052 + across ** 2 * .12) * length;
        const p = new THREE.Vector3(side * width * across, .095 * length ** 2 - thick * sin(a),
          -span(hind) * length + cut).applyAxisAngle(THREE.Object3D.DEFAULT_UP, yaw);
        p.x += side * hinge.x;
        p.y += hinge.y;
        p.z += hinge.z;
        const colour = russet.clone().lerp(dark, .82 * length + .18 * digits * end);
        if (k < 9) {
          const start = point(root);
          const control = new THREE.Vector3(side * (hind ? .315 : .821),
            lerp(start.y, p.y, .73), lerp(start.z, p.z, hind ? .22 : .73));
          p.lerp(control, 1 - joint).lerp(start.lerp(control, joint), 1 - joint);
          colour.lerp(paint(root), 1 - smoothstep(joint, 0, 1));
          return vertex(p, colour, bone, smoothstep(joint, 0, 1), weights[4 * root + 1]);
        }
        const id = vertex(p, colour, bone, 1 - smoothstep(length, .47, .94));
        joints[4 * id] = bone + 1;
        if (k === 28) edge.set(key, id);
        return id;
      }, false);
    }
  }

  relax(xyz, rgb, indices, soften);

  const g = new THREE.BufferGeometry().setIndex(indices);
  g.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joints, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  g.computeVertexNormals();
  // Skinning moves the heels. Fade out the trunk motion across the
  // joint so that the web doesn't receive the same displacement twice.
  const trunkWeight = (i: number) => joints[4 * i] === 0 ? weights[4 * i] : 0;
  bend(g, (p, i) => { p.x += TAIL_SWEEP * tailSway(p.z) * trunkWeight(i); });
  bend(g, (p, i) => { p.y += TAIL_KICK * tailSway(p.z) * trunkWeight(i); });
  bend(g, (p, i) => {
    const breath = (1 - smoothstep(p.z, .25, 1.25)) * (joints[4 * i + 1] === 1 ? 1 : trunkWeight(i));
    p.x *= 1 + .027 * breath;
    p.y += .022 * (p.y + .31) * breath;
  });
  bend(g, (p, i) => { const delta = blink.get(i); if (delta) p.add(delta); });
  return g.translate(0, RIDER_DROP, -RIDER_Z);
}

// Ease the rectangular grid into each rounded joint. Only the transition
// bands relax, leaving the lids, enamel, webbing and rider contacts intact.
function relax(xyz: number[], rgb: number[], indices: number[], soften: Map<number, number>) {
  const adjacent = new Map<number, number[]>();
  for (const id of soften.keys()) adjacent.set(id, []);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    adjacent.get(a)?.push(b);
    adjacent.get(b)?.push(c);
    adjacent.get(c)?.push(a);
  }
  for (let pass = 0; pass < 13; pass++) {
    for (const [id, ring] of adjacent) {
      const weight = .63 * soften.get(id)!;
      for (let d = 0; d < 3; d++) {
        let sum = 0, colour = 0;
        for (const n of ring) {
          sum += xyz[3 * n + d];
          colour += rgb[3 * n + d];
        }
        xyz[3 * id + d] = lerp(xyz[3 * id + d], sum / ring.length, weight);
        rgb[3 * id + d] = lerp(rgb[3 * id + d], colour / ring.length, weight * .32);
      }
    }
  }
}

// Build the bend and its matching normals once. The visible skin and the
// shadow pass then share the same small set of weights every frame.
function bend(g: THREE.BufferGeometry, deform: (v: THREE.Vector3, i: number) => void) {
  const temp = new THREE.BufferGeometry().setIndex(g.index);
  const p = g.attributes.position.clone(), v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    deform(v.fromBufferAttribute(p, i), i);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  temp.setAttribute('position', p);
  temp.computeVertexNormals();
  g.morphTargetsRelative = true;
  for (const attr of ['position', 'normal'] as const) {
    const delta = temp.attributes[attr] as THREE.BufferAttribute;
    for (let i = 0; i < delta.array.length; i++) delta.array[i] -= g.attributes[attr].array[i];
    (g.morphAttributes[attr] ??= []).push(delta);
  }
}
