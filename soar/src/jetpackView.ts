/** Twin outboard turbines. All dimensions are metres in the chest frame. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Effects } from './effects';
import type { Jetpack } from './jetpack';

const SPAN = 0.48, DEPTH = -0.38, OUTLET = -0.43;
// Shrink around the mounting plate so the pack stays against the armour.
const SCALE = 0.65;
const fit = new THREE.Matrix4().makeScale(SCALE, SCALE, SCALE).setPosition(0, 0, -0.2 * (1 - SCALE));
const steel = 0x545952, enamel = 0x797c62, brass = 0x98653d, carbon = 0x292d2d;

export function jetpackGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  function paint(geo: THREE.BufferGeometry, hex: number) {
    const colour = new THREE.Color(hex);
    const rgb = new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3);
    for (let i = 0; i < rgb.count; i++) rgb.setXYZ(i, colour.r, colour.g, colour.b);
    geo.setAttribute('color', rgb);
    parts.push(geo);
  }
  const plate = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
  paint(plate(0.62, 0.58, 0.24).translate(0, 0, -0.32), carbon);
  paint(plate(0.43, 0.51, 0.12).translate(0, 0.035, -0.47), steel);
  paint(plate(0.095, 0.41, 0.13).translate(0, 0.04, -0.48), brass);
  for (const side of [-1, 1]) {
    const x = SPAN * side;
    const ring = (y: number, h: number, top: number, base: number, colour: number) =>
      paint(new THREE.CylinderGeometry(top, base, h, 10).translate(x, y, DEPTH), colour);
    for (const y of [-0.16, 0.17]) paint(plate(0.33, 0.085, 0.19).translate(side * 0.32, y, DEPTH), steel);
    ring(0.04, 0.61, 0.18, 0.16, steel);
    ring(0.39, 0.15, 0.155, 0.2, enamel);
    ring(0.47, 0.025, 0.11, 0.12, carbon);
    ring(0.27, 0.11, 0.2, 0.19, brass);
    ring(-0.135, 0.15, 0.18, 0.18, enamel);
    ring(-0.23, 0.065, 0.19, 0.19, carbon);
    ring(-0.29, 0.06, 0.145, 0.125, brass);
    ring(-0.37, 0.12, 0.13, 0.175, carbon);
    // A swept guard on each nacelle breaks up the silhouette against the sky.
    paint(plate(0.075, 0.51, 0.15).rotateZ(-side * 0.33).translate(side * 0.67, 0.15, DEPTH), brass);
  }
  return mergeGeometries(parts).applyMatrix4(fit);
}

const nozzles = [-1, 1].map(side => new THREE.Vector3(SPAN * side, OUTLET, DEPTH).applyMatrix4(fit));
const outlet = new THREE.Vector3();
export function exhaust(pack: THREE.Mesh, jet: Jetpack, effects: Effects, dt: number) {
  pack.updateWorldMatrix(true, false);
  for (const nozzle of nozzles) {
    outlet.copy(nozzle).applyMatrix4(pack.matrixWorld);
    effects.jet(outlet.toArray(), jet.vel, dt);
  }
}
