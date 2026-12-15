import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SOLDIER_LAYER } from './actorShadows';
import { BRUSHWORK, brushTexture } from './brushstroke';
import { charcoalMaterial } from './charcoal';
import type { Flyer } from './flight';
import { RIDER_Z, RIDER_DROP } from './walrus';
import type { Vec3 } from './world';

const { sin, cos, PI } = Math;
const { smoothstep } = THREE.MathUtils;
const hide = 0x835e50, russet = 0x513b38, cocoa = 0x3e2b2a, chin = 0xb98b6a;
const ink = 0x17161b, ivory = 0xffefc7;

/** One broad wash in rest space, so the pigment follows the swimming skin. */
function paintedHide() {
  const mat = charcoalMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }), 'prop');
  const charcoal = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    charcoal(shader, renderer);
    shader.uniforms.walrusBrush = { value: brushTexture() };
    shader.uniforms.walrusBrushwork = BRUSHWORK;
    shader.fragmentShader = /* glsl */ `
      uniform sampler2D walrusBrush;
      uniform float walrusBrushwork;
      // Blend fine bristle tracks into each stroke at riding distance.
      vec2 daub(vec2 p) { return texture2D(walrusBrush, p, 0.85).rg - 0.5; }
    ` + shader.fragmentShader.replace('#include <color_fragment>', /* glsl */ `
      #include <color_fragment>
      {
        vec3 p = vPaper / 2.4;
        vec3 w = pow(vProjection, vec3(4.0));
        w /= max(0.001, w.x + w.y + w.z);
        p.y += 0.11 * p.z * p.z + 0.045 * sin(p.x * 3.0 + p.z * 5.0);
        p.x += 0.055 * sin(3.6 * p.z + p.y);
        vec2 wash = w.x * daub(p.zy * vec2(0.22, 0.32))
                  + w.y * daub(p.zx * vec2(0.24, 0.34) + 0.35)
                  + w.z * daub(p.xy * vec2(0.25, 0.33) - 0.4);
        float hide = smoothstep(0.025, 0.09, diffuseColor.r) * (1.0 - smoothstep(0.42, 0.95, diffuseColor.r));
        float load = walrusBrushwork * mix(0.17, 1.0, hide);
        vec3 tone = vec3(0.54, 0.58, 0.64) * wash.x + vec3(0.32, 0.05, -0.29) * wash.y;
        diffuseColor.rgb *= max(vec3(0.21), 1.0 + load * tone);
      }
    `);
  };
  return mat;
}

// Stack closed rings along +Z, with a shared vertex at each seam.
function loft(steps: number, sides: number, point: (t: number, a: number) => [number, number, number, THREE.Color]) {
  const xyz: number[] = [], rgb: number[] = [], index: number[] = [];
  for (let i = 0; i <= steps; i++) for (let j = 0; j < sides; j++) {
    const [x, y, z, paint] = point(i / steps, 2 * PI * j / sides);
    xyz.push(x, y, z);
    rgb.push(paint.r, paint.g, paint.b);
    if (i === steps) continue;
    const a = i * sides + j, b = i * sides + (j + 1) % sides;
    index.push(a, a + sides, b, b, a + sides, b + sides);
  }
  const g = new THREE.BufferGeometry().setIndex(index);
  g.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3));
  g.computeVertexNormals();
  return g;
}

// Each joint carries the details that move together in one draw.
class Paint {
  parts: THREE.BufferGeometry[] = [];

  add(g: THREE.BufferGeometry, colour: number) {
    const c = new THREE.Color(colour);
    const rgb = new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3);
    for (let i = 0; i < rgb.count; i++) rgb.setXYZ(i, c.r, c.g, c.b);
    g.setAttribute('color', rgb);
    g.deleteAttribute('uv');
    this.parts.push(g);
  }

  oval(colour: number, at: Vec3, size: Vec3, tilt = 0, yaw = 0) {
    const n = size[0] < 0.06 ? 10 : 24;
    this.add(new THREE.SphereGeometry(1, n, n * 0.66).scale(...size).rotateZ(tilt).rotateY(yaw).translate(...at), colour);
  }

  stroke(colour: number, radius: number, end: number, ...points: Vec3[]) {
    const path = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
    const n = points.length * 3, sides = radius > 0.05 ? 16 : 6;
    const g = new THREE.TubeGeometry(path, n, radius, sides);
    const p = g.attributes.position, normal = g.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      const d = (end - radius) * Math.floor(i / (sides + 1)) / n;
      p.setXYZ(i, p.getX(i) + normal.getX(i) * d, p.getY(i) + normal.getY(i) * d, p.getZ(i) + normal.getZ(i) * d);
    }
    this.add(g, colour);
  }
}

// One continuous hide from the tail stock up the neck to the upper lip.
// Each ring gives depth, half width, crown and underside in metres.
const profile = [
  [-1.54,0.001,-1.27,-1.272], [-1.44,0.26,-1.084,-1.46], [-1.25,0.39,-0.991,-1.565],
  [-1.0,0.54,-0.82,-1.704], [-0.765,0.723,-0.614,-1.87], [-0.45,0.925,-0.395,-2.005],
  [-0.08,1.016,-0.307,-2.068], [0.19,1.014,-0.31,-2.073], [0.47,0.975,-0.32,-2.04],
  [0.64,0.93,-0.312,-1.98], [0.8,0.866,-0.268,-1.875], [0.94,0.778,-0.218,-1.751],
  [1.12,0.655,-0.17,-1.562], [1.31,0.533,-0.208,-1.326], [1.45,0.477,-0.286,-1.192],
  [1.55,0.45,-0.413,-1.12], [1.656,0.451,-0.504,-1.064], [1.764,0.411,-0.557,-1.018],
  [1.85,0.322,-0.615,-0.969], [1.899,0.218,-0.684,-0.938], [1.925,0.002,-0.81,-0.815],
];

// Build the bend and its matching normals once. The visible skin and the
// shadow pass then share the same small set of weights every frame.
function bend(g: THREE.BufferGeometry, deform: (v: THREE.Vector3) => void) {
  const temp = new THREE.BufferGeometry().setIndex(g.index);
  const p = g.attributes.position.clone(), v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    deform(v.fromBufferAttribute(p, i));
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

// The paddle roots follow the shoulders and tail stock in the profile.
const FORE_X = 0.77, REAR_X = 0.18, REAR_Z = -1.18;
const sway = (z: number) => smoothstep(-z, 0, 1.47);
// Scale the skull and its moving details around the crown under her hands.
const HEAD_SCALE = 0.82;
const pivot = new THREE.Vector3(0, -0.23, 1.06);
function body() {
  const tan = new THREE.Color(chin), deep = new THREE.Color(russet), copper = new THREE.Color(0xa37054);
  const muzzle = new THREE.Color(0xb28567);
  const ridge = new THREE.CatmullRomCurve3(profile.map(([z,r,y]) => new THREE.Vector3(r,y,z)), false, 'catmullrom');
  const jaw = new THREE.CatmullRomCurve3(profile.map(([,,,y]) => new THREE.Vector3(0,y,0)), false, 'catmullrom');
  const weights: number[] = [], indices: number[] = [];
  const skin = loft(184, 80, (t, a) => {
    const { x: width, y: crown, z } = ridge.getPoint(t), bottom = jaw.getPoint(t).y;
    const neck = smoothstep(z, 0.58, 1.33), lip = smoothstep(z, 1.51, 1.85);
    weights.push(1 - neck, neck, 0, 0);
    indices.push(0, 1, 0, 0);
    // Soft folds fan out under the neck, thinning out over the spine.
    const edge = z - 0.105 * cos(a) + 0.025 * sin(5 * a + z * 3);
    const wrinkle = (at: number, size: number) => Math.exp(-(((edge - at) / size) ** 2));
    const crease = (wrinkle(0.58, 0.045) + wrinkle(0.81, 0.04) + wrinkle(1.02, 0.032)
      + 0.48 * wrinkle(-0.86, 0.046) + 0.56 * wrinkle(-1.03, 0.034)) * (1 - smoothstep(cos(a), 0.4, 0.96));
    const coat = new THREE.Color(hide).lerp(deep, 0.34 * cos(a) ** 2 + 0.55 * crease);
    const flank = cos(a) - 0.12 * sin(4 * z + sin(a)) + 0.19 * z * z;
    coat.lerp(copper, 0.56 * Math.exp(-((flank - 0.24) ** 2) * 17));
    const bib = -cos(a) + 0.38 * smoothstep(z, 0.2, 1.45) + 0.03 * sin(9 * z + 3 * cos(a));
    coat.lerp(tan, smoothstep(bib, 0.2, 1.03) * (0.86 - 0.45 * crease));
    const sag = 1 - 0.046 * crease;
    const arc = (v: number) => Math.sign(v) * Math.abs(v) ** (1 - 0.28 * lip);
    const y = bottom + (crown - bottom) * (0.5 + 0.5 * arc(cos(a)) * sag);
    const socket = Math.exp(-(((z - 1.445) / 0.116) ** 2) - ((y + 0.52) / 0.078) ** 2);
    // Narrow the top of the shoulder under the rider's calves.
    const shoulder = 0.325 * Math.exp(-(((z - 0.94) / 0.31) ** 2));
    const taper = (1 - neck) * 0.052 + shoulder * smoothstep(cos(a), 0.15, 0.7);
    const x = (width - 0.046 * socket) * arc(sin(a)) * sag * (1 - taper * cos(a));
    const groove = Math.exp(-((x / 0.04) ** 2)) * lip;
    coat.lerp(new THREE.Color(hide), neck).lerp(muzzle, lip * (1 - smoothstep(y,-0.76,-0.51)));
    coat.lerp(deep, Math.min(1, socket + groove * 0.48 + neck * smoothstep(-y,0.96,1.13) * 0.64));
    const scale = 1 - (1 - HEAD_SCALE) * neck;
    return [x * scale, pivot.y + (y - pivot.y) * scale, pivot.z + (z - groove * 0.024 - pivot.z) * scale, coat];
  });
  skin.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4));
  skin.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  bend(skin, v => { v.x += 0.27 * sway(v.z); });
  bend(skin, v => { v.y += 0.16 * sway(v.z); });
  bend(skin, v => {
    const breath = 1 - smoothstep(v.z, 0.25, 1.25);
    v.x *= 1 + 0.027 * breath;
    v.y += 0.022 * (v.y + 0.31) * breath;
  });
  return skin;
}

// Carry an oval section down from the gum, forward under the jaw and
// back up to a fine ivory tip. Keep the rings normal to the centreline.
function tusk(side: number) {
  const curve = new THREE.CatmullRomCurve3([
    [0.31,-0.8,1.665], [0.34,-1.08,1.715], [0.39,-1.39,1.805],
    [0.446,-1.565,1.992], [0.495,-1.526,2.205], [0.538,-1.255,2.358],
  ].map(([x,y,z]) => new THREE.Vector3(side * x, y, z)));
  const amber = new THREE.Color(0xa67547), white = new THREE.Color(ivory);
  const tip = new THREE.Color(0xf9e1af);
  return loft(48, 28, (t, a) => {
    const tangent = curve.getTangentAt(t), p = curve.getPointAt(t);
    const across = new THREE.Vector3(1,0,0).projectOnPlane(tangent).normalize();
    const out = tangent.cross(across);
    const r = 0.124 * (1 - t) ** 0.68 + 0.001;
    p.addScaledVector(across, sin(a) * r * 0.88).addScaledVector(out, cos(a) * r);
    const colour = amber.clone().lerp(white, smoothstep(t, 0.08, 0.44)).lerp(tip, t * t);
    colour.multiplyScalar(0.966 + 0.025 * sin(a * 11 + t * 2) + 0.019 * cos(t * 94));
    return [p.x,p.y,p.z,colour];
  });
}

function face() {
  const paint = new Paint();
  paint.oval(0x78503e, [0,-1.035,1.525], [0.364,0.182,0.311]);
  paint.stroke(cocoa, 0.014, 0.014, [-0.34,-1.047,1.625], [-0.207,-1.012,1.806], [0,-0.984,1.846],
    [0.207,-1.012,1.806], [0.34,-1.047,1.625]);
  for (const s of [-1,1]) {
    paint.parts.push(tusk(s));
    // Paired nostrils in the sloping leather of the nose.
    paint.oval(0x67463a, [s * 0.092,-0.635,1.835], [0.097,0.066,0.053], -s * 0.27, s * 0.21);
    paint.oval(ink, [s * 0.09,-0.631,1.866], [0.057,0.033,0.034], -s * 0.46, s * 0.22);
    // A heavy upper lid and folded skin at the outside corner of the eye.
    paint.stroke(0x593a31, 0.023, 0.005, [s * 0.364,-0.51,1.51], [s * 0.395,-0.466,1.448],
      [s * 0.438,-0.479,1.388], [s * 0.47,-0.503,1.325]);
    paint.stroke(0x67463a, 0.01, 0.003, [s * 0.391,-0.568,1.473], [s * 0.434,-0.588,1.415],
      [s * 0.478,-0.583,1.344]);
  }
  return mergeGeometries(paint.parts);
}

function eyes() {
  const paint = new Paint();
  for (const s of [-1, 1]) {
    paint.oval(cocoa, [s * 0.402,0,1.446], [0.078,0.05,0.038], 0, s * 0.99);
    paint.oval(ink, [s * 0.417,0,1.455], [0.047,0.037,0.034], 0, s * 0.99);
    paint.oval(0xf4dcc3, [s * 0.437,0.012,1.48], [0.008,0.008,0.008]);
  }
  return mergeGeometries(paint.parts);
}

/** A paddle grows from a thick shoulder to five gently scalloped digits.
 * Build both sides in the same frame and mirror at the joint. */
function paddle(hind: boolean) {
  const tip = new THREE.Color(0x392d2c);
  const g = loft(32, 60, (t, a) => {
    const u = 1 - t, w = sin(a), scallop = (1 - cos(w * 5 * PI)) * 0.5;
    const round = Math.sqrt(1 - (2 * t - 1) ** 2);
    const width = (hind ? 0.38 : 0.46) * Math.sqrt(u) * (0.82 + 0.18 * sin(u * PI));
    const finger = scallop * smoothstep(u, 0.45, 0.91);
    const thick = round * (0.215 - 0.154 * u - 0.032 * finger);
    const colour = new THREE.Color(russet).lerp(tip, 0.82 * u + 0.18 * finger);
    return [width * w, thick * cos(a) + 0.095 * u * u, -(hind ? 1.0 : 1.37) * u + (finger * 0.064 + w * w * 0.12) * u, colour];
  });
  bend(g, v => {
    const tip = smoothstep(-v.z / (hind ? 1 : 1.37), 0.28, 1);
    v.y += tip * (0.29 + 0.39 * v.x);
    v.z += 0.065 * tip;
  });
  return g;
}

export class WalrusView extends THREE.Group {
  private readonly scratch = new THREE.Vector3();
  private readonly body: THREE.Mesh;
  private readonly head = new THREE.Bone();
  private readonly eyes: THREE.Mesh;
  private readonly fins: THREE.Mesh[] = [];

  constructor() {
    super();
    this.name = 'Sky walrus';
    this.visible = false;
    const mat = paintedHide();
    // As on the whale, use the far side of the skin for the atlas so
    // grazing light doesn't leave a grid of shadow dots on the flippers.
    const depth = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.BackSide });
    depth.allowOverride = false;
    const part = (geo: THREE.BufferGeometry, x = 0, y = 0, z = 0) => {
      const mesh = geo.attributes.skinWeight ? new THREE.SkinnedMesh(geo, mat) : new THREE.Mesh(geo, mat);
      const caster = geo.attributes.skinWeight ? new THREE.SkinnedMesh(geo, depth) : new THREE.Mesh(geo, depth);
      caster.morphTargetInfluences = mesh.morphTargetInfluences;
      caster.layers.set(SOLDIER_LAYER);
      mesh.add(caster);
      mesh.receiveShadow = true;
      mesh.position.set(x, y + RIDER_DROP, z - RIDER_Z);
      this.add(mesh);
      if (mesh instanceof THREE.SkinnedMesh && caster instanceof THREE.SkinnedMesh) {
        const spine = new THREE.Bone();
        mesh.add(spine);
        spine.add(this.head);
        this.head.position.copy(pivot);
        mesh.bind(new THREE.Skeleton([spine, this.head]));
        caster.bind(mesh.skeleton, mesh.bindMatrix);
      }
      return mesh;
    };
    this.body = part(body());
    const muzzle = part(face());
    this.eyes = part(eyes(), 0, -0.52);
    for (const mesh of [muzzle, this.eyes]) {
      mesh.position.sub(this.body.position).sub(this.head.position);
      mesh.position.multiplyScalar(HEAD_SCALE);
      mesh.scale.setScalar(HEAD_SCALE);
      this.head.add(mesh);
    }
    const fore = paddle(false), rear = paddle(true);
    for (const s of [-1, 1]) this.fins.push(part(fore, s * FORE_X, -1.13, 0.675), part(rear, s * REAR_X, -1.24, REAR_Z));
  }

  update(f: Flyer) {
    const w = f.walrus;
    this.visible = !!w;
    if (!w) return;
    const t = w.beat, effort = w.effort, brake = w.braking, steer = w.steer;
    const climb = Math.max(0, w.trim), dive = Math.max(0, -w.trim);
    const tuck = dive * (1 - brake), direction = 1 - 2 * w.reverse;
    this.position.set(...w.seat).lerp(this.scratch.fromArray(w.previous), 1 - f.renderAlpha);
    this.position.y += w.heave;
    this.rotation.set(w.nod, w.yaw, w.bank, 'YXZ');
    // The wave starts at the shoulders. The hips follow, then the heels
    // and finally the soft webbing. Keep the seat still in this frame.
    const sweep = (0.15 + 0.58 * effort) * sin(t - 0.8) + 0.89 * w.rudder;
    const kick = (0.21 + 0.57 * effort) * sin(2 * t - 1.5) + 0.75 * w.trim;
    const weights = this.body.morphTargetInfluences!;
    weights[0] = sweep;
    weights[1] = kick;
    weights[2] = (1 - 0.65 * effort) * sin(w.age * 2.18) + w.dip * 4;
    // Rotate around the crown under the palms. Let the shoulders carry
    // the roll with a rider, and counter-roll the head when swimming free.
    const ridden = f.mode === 'mounted';
    const idle = (1 - effort) * (ridden ? 0.22 : 1);
    this.head.rotation.set(-0.049 * sin(t + 0.6) + 0.077 * idle * cos(1.4 * w.age) - w.dip * 0.7
      - 0.21 * w.trim - 0.16 * w.pitch - 0.1 * brake,
      (ridden ? 0.17 : 0.28) * steer + 0.18 * idle * sin(1.27 * w.age),
      0.046 * sin(t * 0.5) * idle - w.bank * (ridden ? 0.025 : 0.38), 'YXZ');
    this.eyes.scale.y = HEAD_SCALE * (0.06 + 0.94 * smoothstep(Math.abs(w.age % 4.8 - 3.2), 0.01, 0.135) * (1 - w.dip * 3));
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1, fore = this.fins[i * 2], rear = this.fins[i * 2 + 1];
      // Quicker power stroke, slower recovery. Open both flippers to
      // brake, or just the inside one to bank into a tight corner.
      const inside = steer * s;
      const beat = t - 0.31 * cos(t) + s * 0.15 + inside * 0.46;
      const pull = (0.22 + 0.39 * effort) * (1 - 0.54 * brake) * (1 - 0.64 * tuck) * (1 - 0.32 * inside);
      const fan = 0.94 + pull * cos(beat) + 0.54 * brake + 0.39 * inside + 0.28 * climb - 0.51 * tuck;
      const scoop = direction * pull * sin(beat);
      fore.rotation.set(-0.19 - scoop - 0.36 * inside + 0.38 * climb - 0.27 * tuck,
        -s * THREE.MathUtils.clamp(fan, 0.24, 1.95),
        s * (0.19 + direction * pull * sin(beat - 0.5) + 0.5 * brake - 0.41 * w.trim), 'YXZ');
      fore.morphTargetInfluences![0] = (0.34 + 0.65 * effort) * direction * cos(beat - 0.5) + 0.25 * inside;
      rear.position.x = s * REAR_X + 0.27 * sweep * sway(REAR_Z);
      rear.position.y = RIDER_DROP - 1.24 + 0.16 * kick * sway(REAR_Z);
      rear.rotation.set(0.09 + (0.19 + 0.32 * effort) * sin(2 * t - 2.5 + s * 0.36) - 0.49 * w.pitch,
        -0.51 * sweep - s * (0.46 + 0.19 * cos(2 * t - 1.4) + 0.29 * brake - 0.19 * tuck),
        s * 0.24 + 0.3 * sweep + 0.52 * w.rudder, 'YXZ');
      rear.morphTargetInfluences![0] = (0.3 + 0.46 * effort) * sin(2 * t - 3.8) - 0.37 * w.pitch;
      // Tuck the paddle on the approach side and dip the feet under a
      // rear vault. Give her the space back before the next power stroke.
      const e = w.entry;
      if (e && e.kind !== 'landing') {
        const fold = smoothstep(e.phase, 0, 0.19) * (1 - smoothstep(e.phase, 0.56, 0.84));
        const fin = e.kind === 'rear' ? rear : e.side === s ? fore : null;
        if (fin) {
          fin.rotation.x += (-0.79 - fin.rotation.x) * fold;
          fin.rotation.y += (-s * 0.12 - fin.rotation.y) * fold;
          fin.rotation.z *= 1 - fold;
          if (fin === fore) fin.position.x = s * (FORE_X - 0.23 * fold);
        }
      } else fore.position.x = s * FORE_X;
    }
  }
}
