import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Bow } from './bow';
import type { Character } from './character';
import { STRING, type BowPose } from './bowPose';
import { charcoalMaterial } from './charcoal';

const Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const INK = 0x314159, GOLD = 0xffbf55, CLAY = 0x9c4231, LINEN = 0xfff1bf;
const TIP = 0.605;

// Use the same bend for the painted wood and the two ends of the string.
function bend(point: THREE.Vector3, draw: number) {
  const amount = draw * THREE.MathUtils.smoothstep(Math.abs(point.y), 0.12, TIP);
  point.y -= Math.sign(point.y) * 0.046 * amount;
  point.z -= 0.092 * amount;
  return point;
}

function paint(geometry: THREE.BufferGeometry, colour: number) {
  const n = geometry.getAttribute('position').count, rgb = new THREE.Color(colour);
  const data = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) rgb.toArray(data, i * 3);
  geometry.setAttribute('color', new THREE.BufferAttribute(data, 3));
  return geometry;
}

// A pair of swept, split-colour wings with gold tips and bindings.
function bowGeometry() {
  const pieces: THREE.BufferGeometry[] = [];
  // A slight lateral sweep keeps the silhouette readable from behind.
  const curve = [
    // height, depth, sweep, width, paint
    [0, 0, 0, 0.017, CLAY], [0.1, 0, 0, 0.018, GOLD], [0.12, 0, 0.006, 0.029, INK],
    [0.18, 0.018, 0.04, 0.034, INK], [0.25, 0.013, 0.061, 0.026, GOLD],
    [0.266, 0.01, 0.065, 0.025, CLAY], [0.355, -0.014, 0.075, 0.02, CLAY],
    [0.43, -0.047, 0.067, 0.018, CLAY], [0.53, -0.126, 0.025, 0.013, GOLD],
    [0.545, -0.136, 0.027, 0.015, INK], [TIP, STRING.z, -STRING.x, 0.014, GOLD],
    [0.65, -0.14, 0.044, 0.012, GOLD], [0.72, -0.105, 0.082, 0.002, GOLD],
  ];
  for (const side of [-1, 1]) {
    for (let i = 1; i < curve.length; i++) {
      const [y, z, x, r, colour] = curve[i - 1], [h, d, w, end] = curve[i];
      const tangent = new THREE.Vector3(x - w, side * (h - y), d - z);
      const piece = new THREE.CylinderGeometry(end, r, tangent.length() + 0.004, 8);
      piece.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, tangent.normalize()));
      piece.translate(-(x + w) / 2, side * (h + y) / 2, (z + d) / 2);
      pieces.push(paint(piece.toNonIndexed(), colour));
    }
    const leaf = new THREE.OctahedronGeometry(1).scale(0.019, 0.082, 0.014);
    leaf.rotateZ(side * 0.46).translate(-0.071, side * 0.195, 0.002);
    pieces.push(paint(leaf, GOLD));
  }
  const geometry = mergeGeometries(pieces);
  const drawn = geometry.getAttribute('position').clone();
  const point = new THREE.Vector3();
  for (let i = 0; i < drawn.count; i++) {
    bend(point.fromBufferAttribute(drawn, i), 1);
    drawn.setXYZ(i, point.x, point.y, point.z);
  }
  geometry.morphAttributes.position = [drawn];
  return geometry;
}

function arrowGeometry() {
  const parts = [
    paint(new THREE.CylinderGeometry(0.009, 0.009, 0.73, 6).rotateX(Math.PI / 2).translate(0, 0, -0.43), GOLD),
    paint(new THREE.ConeGeometry(0.034, 0.12, 4).rotateX(Math.PI / 2).translate(0, 0, -0.06), LINEN),
  ];
  for (let i = 0; i < 3; i++) {
    const fin = new THREE.BoxGeometry(0.007, 0.036, 0.098).rotateX(0.23).translate(0, 0.016, -0.694);
    parts.push(paint(fin.rotateZ(i * Math.PI * 2 / 3), i ? CLAY : LINEN));
  }
  return mergeGeometries(parts);
}

export class BowView {
  readonly held = new THREE.Group();
  readonly flying = new THREE.Group();
  private readonly arrow = new THREE.Mesh(arrowGeometry(), charcoalMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }), 'prop'));
  private readonly limbs = new THREE.Mesh(bowGeometry(), this.arrow.material);
  private readonly string = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 1, 5), new THREE.MeshBasicMaterial({ color: LINEN }));
  private readonly other = this.string.clone();
  // Prepare the trail's shared geometry and material before any arrows fly.
  readonly trail = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0, 1, 6).rotateX(Math.PI / 2).translate(0, 0, -0.5),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 1.9, 0.4), transparent: true, opacity: 0.8, depthWrite: false }));

  constructor() {
    this.held.name = 'Bow';
    this.trail.name = 'Arrow trail';
    this.held.visible = false;
    this.arrow.name = 'Arrow';
    this.string.name = 'Upper string';
    this.other.name = 'Lower string';
    this.held.add(this.limbs, this.string, this.other, this.arrow);
    this.held.traverse(o => { o.receiveShadow = true; });
  }

  update(archer: Character, pose: BowPose | undefined, bow: Bow, alpha: number) {
    this.held.visible = archer.ready && !!pose && pose.weight > 0.08;
    if (this.held.visible && pose) {
      const frame = this.held;
      archer.grip.matrixWorld.decompose(frame.position, frame.quaternion, frame.scale);
      frame.scale.setScalar(THREE.MathUtils.smoothstep(pose.weight, 0.08, 0.72));
      this.limbs.morphTargetInfluences![0] = pose.draw;
      // The same point between her fingers drives both halves of the
      // string and the arrow. Only let go while the hands are apart.
      this.arrow.visible = pose.weight === 1 && !pose.release;
      const pull = this.arrow.visible
        ? frame.worldToLocal(new THREE.Vector3().setFromMatrixPosition(archer.pinch.matrixWorld))
        : STRING;
      for (const cord of [this.string, this.other]) {
        const tip = bend(new THREE.Vector3(STRING.x, cord === this.string ? TIP : -TIP, STRING.z), pose.draw);
        cord.position.lerpVectors(pull, tip, 0.5);
        cord.scale.y = tip.distanceTo(pull);
        cord.quaternion.setFromUnitVectors(Y, tip.sub(pull).normalize());
      }
      this.arrow.position.copy(pull).z += 0.795;
    }

    // Reuse the same small set of meshes across shots.
    while (this.flying.children.length < bow.arrows.length) {
      const shot = this.arrow.clone();
      shot.add(this.trail.clone());
      this.flying.add(shot);
    }
    this.flying.children.forEach((mesh, i) => {
      const shot = bow.arrows[i];
      mesh.visible = !!shot;
      if (!shot) return;
      const distance = THREE.MathUtils.lerp(shot.previous, shot.travel, alpha);
      shot.ray.at(distance, mesh.position);
      mesh.quaternion.setFromUnitVectors(Z, shot.ray.direction);
      mesh.children[0].scale.z = Math.min(distance, 5);
    });
  }
}
