import * as T from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { laneX, slopes, type Surface } from './course';
import { ridgeView } from './courseRidgeView';

const pine = 0x15605b, teal = 0x166774, coral = 0xdf5229, gold = 0xf5b338, ivory = 0xfff5d6;

/** Static scenery is a single coloured mesh. Only the training surfaces
 * come from the physics mesh. Paint, climbing grips and distant islands are visual. */
export function courseView(scene: T.Scene, parts: Surface[]) {
  const shapes: T.BufferGeometry[] = [];
  function shape(geo: T.BufferGeometry, color: number, x: number, y: number, z: number) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.deleteAttribute('uv');
    const rgb = new T.Color(color);
    const values = new Float32Array(g.attributes.position.count * 3);
    for (let i = 0; i < values.length; i += 3) rgb.toArray(values, i);
    g.setAttribute('color', new T.BufferAttribute(values, 3));
    shapes.push(g.translate(x, y, z));
  }
  const box = (x: number, y: number, z: number, w: number, h: number, d: number, color: number) =>
    shape(new T.BoxGeometry(w, h, d), color, x, y, z);
  function paint(x: number, y: number, z: number, width: number, height: number, text: string,
      surface: 'floor' | 'wall' = 'floor', ink = '#165462') {
    const canvas = document.createElement('canvas');
    canvas.width = 768; canvas.height = Math.round(768 * height / width);
    const ctx = canvas.getContext('2d')!;
    ctx.font = '900 ' + canvas.height * 0.91 + 'px Arial, sans-serif';
    ctx.fillStyle = ink;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 384, canvas.height * 0.55, 760);
    const map = new T.CanvasTexture(canvas);
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = 8;
    const label = new T.Mesh(new T.PlaneGeometry(width, height),
      new T.MeshLambertMaterial({ map, transparent: true, depthWrite: false }));
    label.rotation.order = 'YXZ';
    label.rotation.y = Math.PI;
    if (surface === 'floor') label.rotation.x = -Math.PI / 2;
    label.position.set(x, y + 0.016, z - 0.012);
    label.receiveShadow = true;
    scene.add(label);
  }
  function panels(base: string, seam: string) {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = base; ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = seam; ctx.lineWidth = 1.5; ctx.strokeRect(0, 0, 256, 256);
    ctx.fillStyle = seam;
    for (const x of [6, 250]) for (const y of [6, 250]) ctx.fillRect(x - 1, y - 1, 2, 2);
    const map = new T.CanvasTexture(c);
    map.colorSpace = T.SRGBColorSpace; map.anisotropy = 8;
    map.wrapS = map.wrapT = T.RepeatWrapping;
    return new T.MeshLambertMaterial({ map });
  }
  const finishes = {
    paving: panels('#d2d4cd', '#bfc5c0'), concrete: panels('#f3eddf', '#d0cabe'),
    chalk: panels('#eeeadb', '#d2c8ba'), lagoon: panels('#389598', '#348689'),
    clay: panels('#d66a45', '#c25b3c'), ochre: panels('#edb252', '#d8a049'),
  };
  const edgeMaterial = new T.LineBasicMaterial({ color: 0x152e39, transparent: true, opacity: 0.24 });
  for (const { geo, finish } of parts) {
    if (finish === 'meadow' || finish === 'granite') {
      ridgeView(scene, geo, finish === 'meadow');
      continue;
    }
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    const { position: p, normal } = g.attributes;
    const uv = new T.BufferAttribute(new Float32Array(p.count * 2), 2);
    const tile = finish === 'paving' ? 3 : 1.8;
    for (let i = 0; i < p.count; i++) {
      const x = Math.abs(normal.getX(i)) > 0.7 ? p.getZ(i) : p.getX(i);
      const y = Math.abs(normal.getY(i)) > 0.6 ? p.getZ(i) : p.getY(i);
      uv.setXY(i, x / tile + 0.5, y / tile);
    }
    g.setAttribute('uv', uv);
    const mesh = new T.Mesh(g, finishes[finish]);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    if (finish !== 'paving') scene.add(new T.LineSegments(new T.EdgesGeometry(g, 28), edgeMaterial));
  }

  const random = T.MathUtils.seededRandom;
  random(789);
  // Gym panels are dotted with shallow resin grips. They don't change
  // the reach rules or require a matching set of tagged collision faces.
  function grips(x: number, z: number, width: number, height: number, bottom = 0) {
    const colors = [teal, ivory, coral, gold, 0x253f5b];
    for (let i = 0; i < Math.floor(width / 0.67); i++) {
      const color = colors[i % colors.length];
      for (let y = bottom + 0.35; y < height - 0.15; y += 0.47 + random() * 0.83) {
        const size = 0.08 + random() * 0.105;
        const dx = i * 0.67 - width / 2 + 0.45 + (random() - 0.5) * 0.47;
        shape(new T.IcosahedronGeometry(size, 0).scale(1, 0.56, 0.3).rotateZ(random() - 0.5), color,
          x + dx, y, z - 0.006);
      }
    }
  }
  grips(1, 14, 6, 5.3);
  grips(-8.5, 15, 6, 5.5);
  grips(0, 30, 16, 16);
  grips(12.5, 30, 7, 3);
  grips(12.5, 30, 7, 10, 3.25);
  grips(-12, 30, 7, 4.1);
  box(0, 15.8, 29.99, 16, 0.4, 0.03, teal);
  for (const s of [-1, 1]) box(7.84 * s, 8, 29.99, 0.32, 16, 0.03, teal);
  for (const [x, z, width, y] of [[9, -0.1, 8, 3.4], [9, -12.4, 8, 2.4], [-27, 13.8, 13, 4.2], [-27, 28.2, 13, 4.2]]) {
    shape(new T.CylinderGeometry(0.065, 0.065, width, 12).rotateZ(Math.PI / 2), 0x254659, x, y, z);
  }
  for (let i = 0; i < 7; i++) box(-8.5, (i + 1) * 0.3 + 0.006, -2.92 + i * 0.8, 6, 0.01, 0.09, gold);
  for (const s of [-1, 1]) box(2.47 * s, 1.11, 4.5, 0.06, 0.02, 3, ivory);
  slopes.forEach((a, i) => paint(laneX(i), 0, -0.4, 2.8, 1.3, a + '°'));
  for (const r of [9.55, 10.1, 10.45]) {
    shape(new T.RingGeometry(r, r + (r === 9.55 ? 0.32 : 0.10), 96).rotateX(-Math.PI / 2), ivory, 28, 0.02, 3);
  }
  // Broad arcs on the concrete distinguish flat ground from the ramps.
  for (const [x, z, r, color] of [[0, 3, 6, ivory], [0, 3, 6.4, coral], [10.5, 16, 4.2, ivory], [-8.5, 15, 6, teal]]) {
    shape(new T.RingGeometry(r, r + 0.12, 96).rotateX(-Math.PI / 2), color, x, 0.009, z);
  }
  for (const x of [-1, 1]) box(6.4 * x, 19.008, 67.5, 0.13, 0.01, 11, ivory);
  box(0, 19.008, 62.35, 16, 0.01, 0.25, gold);

  // Layers of floating basalt and quiet cloud banks frame the track.
  scene.background = new T.Color(0x94d4ed);
  scene.fog = new T.FogExp2(0xb8dfed, 0.012);
  for (let i = 0; i < 80; i++) {
    const angle = i * 2.4, distance = 73 + random() * 60;
    const x = Math.cos(angle) * distance, z = Math.sin(angle) * distance + 22;
    const y = random() * 40 - 9;
    const r = 2 + random() * 7;
    shape(new T.CylinderGeometry(r, r * 0.34, 44, 7), 0x507086, x, y - 22, z);
    shape(new T.CylinderGeometry(r, r, 0.65, 7), 0x86ae75, x, y, z);
    for (let k = 0; k < 7; k++) {
      const tx = x + (random() - 0.5) * r, tz = z + (random() - 0.5) * r, h = random() * 4 + 1.5;
      shape(new T.ConeGeometry(h * 0.19, h, 7), k % 2 ? pine : 0x348770, tx, y + h / 2, tz);
    }
  }
  for (let i = 0; i < 78; i++) {
    const x = random() * 230 - 115, z = random() * 225 - 96;
    for (let j = 0; j < 4; j++) {
      const r = random() * 6 + 4;
      shape(new T.IcosahedronGeometry(r, 1).scale(1.6, 0.8, 1), 0xf4fbff, x + j * 5, -14, z);
    }
  }
  const decor = new T.Mesh(mergeGeometries(shapes), new T.MeshLambertMaterial({ vertexColors: true }));
  decor.receiveShadow = true;
  scene.add(decor);
  const sun = new T.DirectionalLight(0xffedce, 2.08);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(2048);
  Object.assign(sun.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: 1, far: 80 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0001;
  sun.shadow.normalBias = 0.012;
  scene.add(sun, sun.target, new T.HemisphereLight(0xd7efff, 0xffdeca, 1.95));
  return (target: T.Vector3) => {
    sun.target.position.copy(target);
    sun.position.copy(target).add(new T.Vector3(19, 26, -14));
  };
}
