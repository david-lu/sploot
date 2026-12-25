/**
 * What each kind of soldier holds. The two modelled props (the rifle and the launcher) serve as they are. The others
 * are the rifle with parts added in its own frame (barrel along +z, top along +y), or a blade in its place, so every
 * one sits in the same grip and falls from the hand the same way.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { charcoalMaterial } from './charcoal';
import type { Kind } from './npcs';

const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const tube = (r: number, l: number, x: number, y: number, z: number, sides = 8) =>
  new THREE.CylinderGeometry(r, r, l, sides).rotateX(Math.PI / 2).translate(x, y, z);

/** Where the rifle's own geometry ends at the muzzle, the line its barrel lies on, and the top of its receiver. */
const FRONT = 0.4, BORE = 0.05, TOP = 0.115;
/** Where the right fist closes, in the hand's own frame (y to the knuckles, -x the palm, z the thumb). scripts/bake-soldier.py seats the rifle's grip there. */
const PALM = new THREE.Vector3(-0.035, 0.06, -0.005);
/** Where the long rifle's barrel ends and where its scope is, in the prop's own frame: the laser leaves the first, and the eye goes behind the second. */
export const RIFLE_MUZZLE: [number, number, number] = [0, BORE, FRONT + 0.67], RIFLE_SCOPE: [number, number, number] = [0, TOP + 0.045, -0.13];

export function soldierProps(rifle: THREE.Mesh, launcher: THREE.Mesh): Record<Kind, THREE.Mesh> {
  const dark = charcoalMaterial(new THREE.MeshLambertMaterial({ color: 0x3d4039 }), 'prop');
  const edge = new THREE.MeshBasicMaterial({ color: 0xff3a6a });
  const fitted = (name: string, ...parts: THREE.BufferGeometry[]) => {
    const prop = rifle.clone();
    prop.name = name;
    const extra = new THREE.Mesh(mergeGeometries(parts)!, dark);
    extra.layers.mask = rifle.layers.mask;
    prop.add(extra);
    return prop;
  };
  // Twin bores out of the shroud, a rib along the top, and a pump under the fore-end.
  const shotgun = fitted('Shotgun',
    tube(0.026, 0.3, -0.024, BORE, FRONT + 0.1), tube(0.026, 0.3, 0.024, BORE, FRONT + 0.1),
    box(0.03, 0.02, 0.3, 0, TOP + 0.008, 0.2), box(0.07, 0.05, 0.16, 0, -0.035, 0.13));
  // A long barrel with a brake, and a scope over the receiver.
  const marksman = fitted('LongRifle',
    tube(0.014, 0.64, 0, BORE, FRONT + 0.3, 6), box(0.04, 0.04, 0.09, 0, BORE, FRONT + 0.62),
    tube(0.028, 0.26, 0, TOP + 0.045, 0), box(0.02, 0.04, 0.04, 0, TOP + 0.01, -0.08), box(0.02, 0.04, 0.04, 0, TOP + 0.01, 0.08));
  // A short fat tube and the drum that feeds it.
  const grenadier = fitted('GrenadeLauncher',
    tube(0.052, 0.3, 0, BORE, FRONT + 0.08, 10),
    new THREE.CylinderGeometry(0.085, 0.085, 0.09, 12).rotateZ(Math.PI / 2).translate(0, -0.09, 0.12));
  // A hilt through the fist and a long flat blade ahead of it, its edge lit.
  const blade = new THREE.Mesh(mergeGeometries([box(0.035, 0.035, 0.3, 0, 0, -0.05), box(0.02, 0.13, 0.03, 0, 0, 0.11), box(0.012, 0.075, 0.95, 0, 0, 0.6)])!, dark);
  blade.name = 'Blade';
  blade.position.copy(PALM).y -= 0.04; blade.quaternion.copy(rifle.quaternion); blade.scale.copy(rifle.scale);
  blade.visible = false;
  const lit = new THREE.Mesh(box(0.016, 0.014, 0.93, 0, -0.04, 0.6), edge);
  blade.add(lit);
  return { rifle: rifle.clone(), rocket: launcher.clone(), shotgun, marksman, grenadier, blade };
}
