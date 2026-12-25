/**
 * What each kind of soldier holds. The two modelled props (the SMG and the launcher) serve as they are. The others
 * are the SMG with parts added in its own frame (barrel along +z, top along +y), or a blade in its place, so every
 * one sits in the same grip and falls from the hand the same way.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { charcoalMaterial } from './charcoal';
import type { Kind } from './npcs';

const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const tube = (r: number, l: number, x: number, y: number, z: number, sides = 8) =>
  new THREE.CylinderGeometry(r, r, l, sides).rotateX(Math.PI / 2).translate(x, y, z);

/** The muzzle end of the SMG's own geometry, and the line its barrel lies on. */
const FRONT = 0.42, BORE = 0.05;

export function soldierProps(smg: THREE.Mesh, launcher: THREE.Mesh): Record<Kind, THREE.Mesh> {
  const dark = charcoalMaterial(new THREE.MeshLambertMaterial({ color: 0x3d4039 }), 'prop');
  const edge = new THREE.MeshBasicMaterial({ color: 0xff3a6a });
  const fitted = (name: string, ...parts: THREE.BufferGeometry[]) => {
    const prop = smg.clone();
    prop.name = name;
    const extra = new THREE.Mesh(mergeGeometries(parts)!, dark);
    extra.layers.mask = smg.layers.mask;
    prop.add(extra);
    return prop;
  };
  // Twin bores under a broad shroud, and a pump beneath.
  const shotgun = fitted('Shotgun',
    tube(0.03, 0.42, -0.026, BORE, FRONT + 0.1), tube(0.03, 0.42, 0.026, BORE, FRONT + 0.1),
    box(0.11, 0.035, 0.3, 0, BORE + 0.04, FRONT - 0.02), box(0.07, 0.06, 0.18, 0, BORE - 0.07, FRONT + 0.02));
  // A long barrel with a brake, and a scope over the receiver.
  const marksman = fitted('LongRifle',
    tube(0.014, 0.62, 0, BORE, FRONT + 0.3, 6), box(0.04, 0.04, 0.09, 0, BORE, FRONT + 0.62),
    tube(0.028, 0.26, 0, 0.2, 0.02), box(0.02, 0.05, 0.04, 0, 0.165, -0.06), box(0.02, 0.05, 0.04, 0, 0.165, 0.1));
  // A short fat tube and the drum that feeds it.
  const grenadier = fitted('GrenadeLauncher',
    tube(0.052, 0.3, 0, BORE, FRONT + 0.08, 10),
    new THREE.CylinderGeometry(0.1, 0.1, 0.09, 12).rotateZ(Math.PI / 2).translate(0, -0.1, 0.16));
  // In the same grip: a hilt through the fist and a long flat blade ahead of it, its edge lit.
  const blade = new THREE.Mesh(mergeGeometries([box(0.035, 0.035, 0.3, 0, 0, -0.05), box(0.02, 0.13, 0.03, 0, 0, 0.11), box(0.012, 0.075, 0.95, 0, 0, 0.6)])!, dark);
  blade.name = 'Blade';
  blade.position.copy(smg.position); blade.quaternion.copy(smg.quaternion); blade.scale.copy(smg.scale);
  blade.visible = false;
  const lit = new THREE.Mesh(box(0.016, 0.014, 0.93, 0, -0.04, 0.6), edge);
  blade.add(lit);
  return { rifle: smg.clone(), rocket: launcher.clone(), shotgun, marksman, grenadier, blade };
}
