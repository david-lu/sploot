/** Pool the nearby soldiers. Lights, stand-ins and animated bodies share the same cutoff. */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneRigged } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { GunnerMotion, HIPS_CATCH } from './gunnerMotion';
import { charcoalMaterial, charcoalMesh, ROOFTOP_PAINT, SOLDIER_PAINT } from './charcoal';
import { facingYaw, turnRate, type Gunner, type Gunners, type Kind } from './npcs';
import { RIFLE_MUZZLE, soldierProps } from './soldierProps';
import type { Effects } from './effects';
import { exhaust, jetpackGeometry } from './jetpackView';
import { GunnerFall } from './gunnerFall';
import { GUNNER_HEIGHT } from './figureSize';
import { SOLDIER_LAYER } from './actorShadows';
import { ragdollReady, type Ragdoll } from './ragdoll';

/** How many are bodies at once and how near (m) the camera one has to be. */
const BODIES = 8;
const CREW_REACH = 320;
/**
 * Who gets the animated bodies when there are more soldiers than bodies: the nearest, but a soldier on the move
 * counts as MOVER times nearer than it is, and goes on counting so for MOVED seconds after it stops (so a body
 * isn't passed back and forth at every halt). A stand-in can't walk: one sliding across a roof is seen from much
 * further off than one standing a little too still.
 */
const MOVER = 3, MOVED = 1.5;
export { GUNNER_HEIGHT };
/** The first riggedCount soldiers have animated bodies. The rest need a nearby fallback. */
export interface GunnerDrawList {
  nearby: Gunner[]; riggedCount: number;
  /** Each animated marksman's rifle: where its muzzle is, which way its barrel points, and how far it's up and on her (0..1). */
  muzzles?: Map<Gunner, Muzzle>;
  /** Which way each is drawn facing, about y: a body's hips, or a stand-in's. One heading, through a change from one to the other. */
  headings?: Map<Gunner, number>;
}
export interface Muzzle { from: THREE.Vector3; along: THREE.Vector3; aimed: number }

interface Body {
  root: THREE.Group;
  head: THREE.Object3D;
  motion: GunnerMotion;
  skeleton: THREE.Bone[];
  who: Gunner | null;
  visualOnly: boolean;
  /** One prop for each kind of soldier, all in the right hand. Only its own shows. */
  props: Record<Kind, THREE.Mesh>;
  pack: THREE.Mesh;
}

// Three normally updates every bone even when its parent is hidden.
// Inactive pool entries need no pose until the next assignment.
class BodyRoot extends THREE.Group {
  override updateMatrixWorld(force?: boolean) {
    if (this.visible) super.updateMatrixWorld(force);
  }
}

export class GunnerBodies {
  readonly group = new THREE.Group();
  ready = false;
  private bodies: Body[] = [];
  /** The active falls step alongside the flyer at the game's fixed rate. */
  readonly ragdolls: Ragdoll[] = [];
  private falls = new WeakMap<Gunner, GunnerFall | null>();

  private limit = BODIES;
  /** When (by this clock, s) each soldier was last on the move. */
  private clock = 0;
  private moved = new WeakMap<Gunner, number>();
  private createBody?: () => void;

  /** Grow on demand. Reuse the parked rigs when switching back and forth. */
  setDetail(limit: number) {
    this.limit = limit;
    if (!this.createBody || this.bodies.length >= this.limit) return false;
    while (this.bodies.length < this.limit) this.createBody();
    return true;
  }

  async load(url: string) {
    const loader = new GLTFLoader();
    const [gltf, props] = await Promise.all([
      loader.loadAsync(url), loader.loadAsync(THREE.LoaderUtils.extractUrlBase(url) + 'gunner-props.glb'),
      ragdollReady,
    ]);
    const model = gltf.scene;
    model.updateMatrixWorld(true);
    // Measure the actual rest mesh, just as for Fey. Keep the boots at roof level.
    const bounds = new THREE.Box3().setFromObject(model, true);
    const sole = bounds.min.y, scale = GUNNER_HEIGHT / (bounds.max.y - sole);
    // Paint once before cloning. All rigs and the dropped props share their materials.
    model.traverse(o => {
      if (o instanceof THREE.SkinnedMesh) {
        charcoalMesh(o, 'metal');
        for (const m of [o.material].flat()) (m as THREE.MeshLambertMaterial).color.copy(SOLDIER_PAINT);
      }
    });
    // Each prop is one centred mesh. Its node transform fits the right hand
    // and its local bounds follow the same mesh when it falls.
    const finish = charcoalMaterial(new THREE.MeshLambertMaterial({ color: ROOFTOP_PAINT, vertexColors: true }), 'prop');
    const template = (name: string) => {
      const mesh = props.scene.getObjectByName(name);
      if (!(mesh instanceof THREE.Mesh)) throw new Error(`soar: missing soldier prop ${name}`);
      mesh.material = finish;
      mesh.visible = false;
      return mesh;
    };
    const rifle = template('Rifle'), rocketLauncher = template('RocketLauncher');
    const turbines = jetpackGeometry();
    this.createBody = () => {
      const copy = cloneRigged(model) as THREE.Group;
      copy.scale.multiplyScalar(scale);
      copy.position.y = -sole * scale;
      const skeleton: THREE.Bone[] = [];
      copy.traverse(o => { if (o instanceof THREE.Bone) skeleton.push(o); });
      const props = soldierProps(rifle, rocketLauncher);
      copy.getObjectByName('hand_r')!.add(...Object.values(props));
      const pack = new THREE.Mesh(turbines, finish);
      pack.name = 'Jetpack';
      pack.scale.setScalar(1 / scale);
      pack.visible = false;
      copy.getObjectByName('spine_03')!.add(pack);
      const root = new BodyRoot();
      // Cloning a prop on release preserves its shadow layer.
      copy.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        o.layers.enable(SOLDIER_LAYER);
        o.renderOrder = 1;
        if (o instanceof THREE.SkinnedMesh) {
          // Test each view independently, including the three shadow tiles.
          // Leave room for a fully extended fall around the root. A cached
          // rest-pose sphere would miss the animated limbs.
          const bounds = new THREE.Sphere(new THREE.Vector3(), 2 * GUNNER_HEIGHT);
          o.intersectsFrustum = frustum => {
            bounds.center.setFromMatrixPosition(root.matrixWorld);
            return frustum.intersectsSphere(bounds);
          };
        }
      });
      root.add(copy);
      this.group.add(root);
      // Establish the scaled rest pose for bounds before parking the rig.
      root.updateMatrixWorld(true);
      root.visible = false;
      const motion = new GunnerMotion(root, skeleton, scale, props.rifle);
      this.bodies.push({ root, head: copy.getObjectByName('Head')!, motion, skeleton, props, pack, who: null, visualOnly: false });
    };
    while (this.bodies.length < this.limit) this.createBody();
    this.ready = true;
  }

  /** Follow the helmet through turns and flinches. Between rendered poses,
   * carry the same offset along with the soldier's physics position. */
  headCentre(g: Gunner, out: THREE.Vector3) {
    const body = this.bodies.find(b => b.who === g);
    if (!body || body.visualOnly) return false;
    const { head, root } = body;
    head.updateWorldMatrix(true, false);
    // Centre of the helmet mesh in the Head joint's local coordinates.
    out.set(0, 0.09, 0.013).applyMatrix4(head.matrixWorld);
    out.x += g.pos[0] - root.position.x;
    out.z += g.pos[2] - root.position.z;
    if (g.jet) out.y += g.pos[1] - root.position.y;
    return true;
  }

  private release(b: Body) {
    if (!b.who) return;
    const fall = this.falls.get(b.who);
    if (fall?.ragdoll) this.falls.set(b.who, null);
    fall?.hide();
    b.who = null;
    b.root.visible = false;
  }

  /** Free active physics bodies before the next step and forget settled and offscreen falls. */
  reset() {
    this.headings.clear();
    for (const b of this.bodies) this.release(b);
    this.ragdolls.length = 0;
    this.falls = new WeakMap();
  }

  private muzzles = new Map<Gunner, Muzzle>();
  private headings = new Map<Gunner, number>();
  private spare: Muzzle[] = [];

  /** Choose the nearby soldiers once for both the animated bodies and npcsView. */
  update(npcs: Gunners, eye: THREE.Vector3, dt: number, alpha = 1, effects?: Effects): GunnerDrawList {
    this.ragdolls.length = 0;
    // Most of the city is out of range. Only allocate sort entries for
    // visible crews, keeping the same priority and nearest-first order (those on the move counted nearer: see MOVER).
    const candidates: { g: Gunner; distanceSq: number; priority: boolean }[] = [];
    this.clock += dt;
    for (const g of npcs.gunners) {
      const fall = this.falls.get(g);
      if (fall === null) continue;
      const x = g.pos[0] - eye.x, y = g.pos[1] - eye.y, z = g.pos[2] - eye.z;
      const distanceSq = fall ? fall.position.distanceToSquared(eye) : x * x + y * y + z * z;
      if (distanceSq >= CREW_REACH * CREW_REACH || !npcs.grounded(g)) continue;
      // Reserve a rig through impact, even if the camera passes other soldiers mid-swoop.
      const priority = (!!g.jet && !g.down) || !!g.pinned || (g.down === Infinity && !fall) || !!fall?.ragdoll;
      if (g.speed > 0 || g.turn > 0 || g.leap) this.moved.set(g, this.clock);
      const mover = this.clock - (this.moved.get(g) ?? -Infinity) < MOVED;
      candidates.push({ g, distanceSq: mover ? distanceSq / (MOVER * MOVER) : distanceSq, priority });
    }
    const nearby = candidates.sort((a, b) => Number(b.priority) - Number(a.priority) || a.distanceSq - b.distanceSq).map(x => x.g);
    const rigged = this.ready ? nearby.slice(0, this.limit) : [];
    const muzzles = this.muzzles;
    muzzles.clear();
    // A fall that has left the loaded city can no longer collide with its walls.
    for (const b of this.bodies) if (b.who && !rigged.includes(b.who)) this.release(b);
    for (let i = 0; i < rigged.length; i++) {
      const g = rigged[i];
      const current = this.bodies.find(b => b.who === g);
      // Extra animated figures must leave gameplay and the pool of
      // simulated falls unchanged when the player switches quality.
      const visualOnly = i >= BODIES;
      const dead = g.down === Infinity;
      if (visualOnly && dead) {
        if (current) this.release(current);
        continue;
      }
      const b = current ?? this.bodies.find(b => !b.who)!;
      const reset = !current || b.visualOnly !== visualOnly;
      b.visualOnly = visualOnly;
      if (reset) {
        b.who = g;
        // (From a stand-in, the body takes over facing where the stand-in was.)
        b.motion.reset(g, this.headings.get(g));
      }
      b.root.visible = true;
      b.pack.visible = !!g.jetpack;
      for (const kind in b.props) b.props[kind as Kind].visible = !dead && g.kind === kind;
      if (!dead) {
        b.motion.draw(g, dt);
        this.headings.set(g, b.motion.heading);
        if (g.kind === 'marksman') {
          // (Its laser and its shot leave the rifle it's holding, wherever the pose has put that.)
          const prop = b.props.marksman;
          prop.updateWorldMatrix(true, false);
          const muzzle = this.spare[muzzles.size] ??= { from: new THREE.Vector3(), along: new THREE.Vector3(), aimed: 0 };
          prop.localToWorld(muzzle.from.fromArray(RIFLE_MUZZLE));
          muzzle.along.set(0, 0, 1).transformDirection(prop.matrixWorld);
          muzzle.aimed = b.motion.aimed;
          muzzles.set(g, muzzle);
        }
        if (!visualOnly && g.jet && effects && dt > 0) exhaust(b.pack, g.jet, effects, dt);
        continue;
      }
      let fall = this.falls.get(g);
      if (!fall) {
        // Usually the pinned robot is already on screen. A newly assigned rig needs a pose first.
        if (reset) b.motion.draw({ ...g, down: 0 }, 0);
        const prop = b.props[g.kind];
        fall = new GunnerFall(npcs.world, b.root, b.skeleton, g.yaw, prop, g.launch, g.blow, b.motion.releasedHands());
        this.falls.set(g, fall);
      }
      fall.draw(b.root, b.skeleton, alpha, dt);
      if (fall.position.y < (npcs.world.bottom ?? -Infinity)) {
        fall.hide();
        this.falls.set(g, null);
        b.root.visible = false;
      } else if (fall.ragdoll) this.ragdolls.push(fall.ragdoll);
    }
    // The stand-ins: from where each was drawn (a body, as like as not), round to its facing no quicker than a body would come.
    const headings = this.headings;
    for (const g of headings.keys()) if (!nearby.includes(g)) headings.delete(g);
    for (let i = rigged.length; i < nearby.length; i++) {
      const g = nearby[i], face = facingYaw(g), was = headings.get(g);
      if (was === undefined || g.down > 0) { headings.set(g, face); continue; }
      const most = HIPS_CATCH * turnRate(g) * dt, by = Math.atan2(Math.sin(face - was), Math.cos(face - was));
      headings.set(g, was + Math.max(-most, Math.min(most, by)));
    }
    return { nearby, riggedCount: rigged.length, muzzles, headings };
  }
}
