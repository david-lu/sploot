/**
 * The gunners, drawn: a dark figure on each roof with a red lamp over it (to
 * be seen from a distance), the thin beam it aims along while a shot
 * charges, and the bolts in flight.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MUZZLE, type Gunner, type Gunners } from './npcs';

const MAX_BOLTS = 96;
/** How big the figures are drawn (1: her size), and how far above the weapon's real height that puts it. */
const SIZE = 2, LIFT = MUZZLE * (SIZE - 1);

export class GunnersView {
  readonly group = new THREE.Group();
  private figures: THREE.InstancedMesh;
  private lamps: THREE.InstancedMesh;
  private beams: THREE.LineSegments;
  private bolts: THREE.InstancedMesh;
  private index = new Map<Gunner, number>();
  private wasAwake: Gunner[] = [];
  private blink = false;
  private tmp = { m: new THREE.Matrix4(), q: new THREE.Quaternion(), p: new THREE.Vector3(), Y: new THREE.Vector3(0, 1, 0), size: new THREE.Vector3(SIZE, SIZE, SIZE), none: new THREE.Vector3(0, 0, 0), flat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2) };

  constructor(readonly npcs: Gunners) {
    const n = npcs.gunners.length;
    // The figure: legs, trunk and head, and the weapon held out ahead (+z).
    const part = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);
    const figure = mergeGeometries([
      part(new THREE.BoxGeometry(0.22, 0.9, 0.26), -0.16, 0.45, 0), part(new THREE.BoxGeometry(0.22, 0.9, 0.26), 0.16, 0.45, 0),
      part(new THREE.BoxGeometry(0.62, 0.75, 0.36), 0, 1.27, 0),
      part(new THREE.SphereGeometry(0.2, 8, 6), 0, 1.85, 0),
      part(new THREE.BoxGeometry(0.12, 0.14, 1.3), 0.22, MUZZLE, 0.55),
    ])!;
    this.figures = new THREE.InstancedMesh(figure, new THREE.MeshLambertMaterial({ color: 0x23262e }), n);
    this.lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.4, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff3020 }), n);
    this.figures.frustumCulled = false; this.lamps.frustumCulled = false;
    const beamGeo = new THREE.BufferGeometry();
    beamGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
    this.beams = new THREE.LineSegments(beamGeo, new THREE.LineBasicMaterial({ color: 0xff2414 }));
    this.beams.frustumCulled = false;
    this.bolts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.22, 0.22, 9), new THREE.MeshBasicMaterial({ color: 0xff5a3c }), MAX_BOLTS);
    this.bolts.frustumCulled = false; this.bolts.count = 0;
    this.group.add(this.figures, this.lamps, this.beams, this.bolts);
    npcs.gunners.forEach((g, i) => this.index.set(g, i));
    for (const g of npcs.gunners) this.place(g, false);
    this.update();
  }

  /** One gunner's figure, lamp and beam, put where it is now. */
  private place(g: Gunner, body: boolean) {
    const i = this.index.get(g)!, { m, q, p } = this.tmp;
    // (Down, the plain figure lies on its back, and its lamp's out.)
    q.setFromAxisAngle(this.tmp.Y, g.yaw);
    if (g.down > 0) q.multiply(this.tmp.flat);
    this.figures.setMatrixAt(i, m.compose(p.set(g.pos[0], g.pos[1] + (g.down > 0 ? 0.4 : 0), g.pos[2]), q, body ? this.tmp.none : this.tmp.size));
    this.lamps.setMatrixAt(i, g.down > 0 ? m.makeScale(0, 0, 0) : m.makeTranslation(g.pos[0], g.pos[1] + (body ? 2.6 : 5), g.pos[2]));
    // The aiming beam: from the weapon to her while the shot charges, steady at first and flickering as it's about to fire.
    const pos = this.beams.geometry.getAttribute('position') as THREE.BufferAttribute;
    const a = this.npcs.muzzle(g), on = g.sees ? Math.max(g.aim, g.burst > 0 ? 1 : 0) : 0, b = on > 0.02 && (on < 0.65 || this.blink) ? g.at : a;
    pos.setXYZ(i * 2, a[0], a[1] + (body ? 0 : LIFT), a[2]); pos.setXYZ(i * 2 + 1, b[0], b[1], b[2]);
  }

  /** (`bodies`: the gunners drawn as rigged characters this frame, so not as plain figures too.) */
  update(bodies?: Set<Gunner>) {
    const { m, q, p } = this.tmp;
    this.blink = Math.floor(performance.now() / 55) % 2 === 0;
    // (Only the ones awake can have moved or be aiming: the rest are as they were last drawn.)
    for (const g of this.wasAwake) if (!this.npcs.awake.includes(g)) this.place(g, false);
    this.wasAwake = this.npcs.awake;
    for (const g of this.npcs.awake) this.place(g, !!bodies?.has(g));
    this.figures.instanceMatrix.needsUpdate = true; this.lamps.instanceMatrix.needsUpdate = true;
    (this.beams.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    const n = Math.min(this.npcs.bolts.length, MAX_BOLTS), Z = new THREE.Vector3(0, 0, 1), d = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < n; i++) {
      const b = this.npcs.bolts[i];
      this.bolts.setMatrixAt(i, m.compose(p.set(b.pos[0], b.pos[1], b.pos[2]), q.setFromUnitVectors(Z, d.set(b.vel[0], b.vel[1], b.vel[2]).normalize()), one));
    }
    this.bolts.count = n;
    this.bolts.instanceMatrix.needsUpdate = n > 0;
  }
}
