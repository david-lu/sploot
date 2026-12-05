/**
 * monet's viewer: sploot's, with physics (walking on the scene's collision,
 * see physics.ts and collision.ts) and a third-person camera that follows a
 * character (see character.ts).
 *
 * Physics walks the controls' camera as before: it's the character's eyes.
 * In first person the picture is drawn from there. In third person it's
 * drawn from a camera on a boom behind and above the head, turned as the
 * controls turn (drag or move the mouse to swing it round), pulled in where
 * the collision is in the way; the character stands under the eyes.
 */
import { SplootViewer, lookAt, normalize, type ViewerOptions, type Vec3 } from 'sploot';
import { buildCollision, defaultCollision, type CollisionGrid, type CollisionSettings } from './collision';
import { Physics } from './physics';
import { Character } from './character';
import { loadGltf } from './gltf';
import { VoxelOverlay } from './voxels';

export type CameraView = 'first' | 'third';

export interface MonetOptions extends ViewerOptions {
  /** First or third person to start (default 'third'). */
  view?: CameraView;
}

export class MonetViewer extends SplootViewer {
  /** Walking on the scene (see `setPhysics`). */
  readonly physics: Physics;
  /** The figure the third-person camera follows. */
  readonly character = new Character();
  /** Called when the scene's collision starts building (null) and when it's ready. */
  onCollision?: (grid: CollisionGrid | null) => void;
  /** The boom's length, in eye heights, its height over the eyes, and how far the camera tips down from where the controls look (radians). */
  boom = 3;
  boomRise = 0.3;
  boomTilt = 0.12;

  private viewMode: CameraView;
  private collisionGrid: CollisionGrid | null = null;
  /** The cleaned splats the collision is (being) built from. */
  private collisionFrom: object | null = null;
  /** Stops the build in progress (when another replaces it). */
  private collisionAbort: AbortController | null = null;
  private collisionSettingsValue: CollisionSettings = { ...defaultCollision };
  private collisionShown = false;
  private overlay: VoxelOverlay;
  /** The boom's length now (eased: in at once where something's in the way, out slowly), world units. */
  private boomNow: number | null = null;
  /** The view the last frame was drawn from. */
  private lastView: Float32Array | null = null;

  constructor(opts: MonetOptions = {}) {
    super(opts);
    this.viewMode = opts.view ?? 'third';
    this.physics = new Physics(this.controls);
    // A walk the legs can keep up with (sploot's was nearer a jog), and a run.
    this.physics.walkSpeed = 1.2;
    this.physics.runFactor = 2.6;
    this.controls.collide = (from, to) => this.physics.resolve(from, to);
    this.overlay = new VoxelOverlay(this.renderer.gl);
    this.character.layer.visible = this.viewMode === 'third';
    this.addLayer(this.character.layer);
  }

  // --- The camera.

  /** First or third person. */
  get view(): CameraView {
    return this.viewMode;
  }
  set view(v: CameraView) {
    if (v === this.viewMode) return;
    this.viewMode = v;
    this.character.layer.visible = v === 'third';
    this.boomNow = null;
    this.layerChanged();
  }

  /** The eye height the body (and the character) is sized to: physics', or a share of the orbit distance until it's measured. */
  private get eyeHeight() {
    return this.physics.eyeHeight ?? this.controls.distance * 0.2;
  }

  protected step(dt: number, now: number) {
    this.physics.step(dt);
    const c = this.controls, up = normalize(c.up), h = this.eyeHeight;
    const eye = c.eye();
    const { forward } = c.levelAxes();
    const run = this.physics.walkSpeed * h;
    const moved = this.character.update(dt, {
      feet: [eye[0] - up[0] * h, eye[1] - up[1] * h, eye[2] - up[2] * h],
      up,
      height: h / this.character.eye,
      walkSpeed: run,
      runSpeed: run * this.physics.runFactor,
      inAir: this.physics.inAir,
    }, forward);
    if (moved && this.viewMode === 'third') this.layerChanged();
    // The boom easing out again needs frames of its own.
    if (this.viewMode === 'third' && this.boomNow !== null && this.boomNow < this.boom * h * 0.999) this.invalidate();
    void now;
  }

  protected viewMatrix(): Float32Array {
    const view = this.viewMode === 'third' ? this.thirdPerson() : this.controls.view();
    this.lastView = view;
    return view;
  }

  /** The third-person view: from the boom behind the eyes, looking the way the controls look. */
  private thirdPerson(): Float32Array {
    const c = this.controls, v = c.view();
    const up = normalize(c.up), h = this.eyeHeight;
    const eye = c.eye();
    const fwd: Vec3 = [-v[2], -v[6], -v[10]];
    const lift = this.boomRise * h;
    const pivot: Vec3 = [eye[0] + up[0] * lift, eye[1] + up[1] * lift, eye[2] + up[2] * lift];
    // As long as nothing's in the way (less a little, so the near plane doesn't clip into it).
    let want = this.boom * h;
    const g = this.collisionGrid;
    if (g) {
      const hit = g.raycast(pivot, [-fwd[0], -fwd[1], -fwd[2]], want);
      if (hit !== null) want = Math.max(hit - g.voxel * 1.5, h * 0.3);
    }
    const now = this.boomNow;
    this.boomNow = now === null || want < now ? want : now + (want - now) * 0.08;
    const b = this.boomNow;
    const at: Vec3 = [pivot[0] - fwd[0] * b, pivot[1] - fwd[1] * b, pivot[2] - fwd[2] * b];
    // Tipped down a little, so the whole figure is in the picture, in its lower half.
    const t = Math.tan(this.boomTilt);
    return lookAt(at, [0, 1, 2].map((i) => at[i] + fwd[i] - up[i] * t) as Vec3, up);
  }

  protected afterDraw() {
    if (!this.collisionShown || this.snapshotting || !this.lastView) return;
    const { width, height } = this.canvas;
    this.overlay.draw(this.lastView, this.controls.projection(width / height), width, height, this.controls.up);
  }

  protected splatsChanged() {
    this.character.reset();
    this.boomNow = null;
    this.ensureCollision();
  }

  /**
   * Swap the character for a rigged glTF model (.glb or .gltf): its clips
   * are found by name (idle, walk, run, jump), and it's sized to the body.
   */
  async loadCharacter(url: string) {
    const model = await loadGltf(url);
    if (this.disposed) return;
    this.character.setModel(model);
    this.layerChanged();
  }

  // --- Physics and the collision.

  /**
   * Physics: walking on the scene, stopped by walls and floating over the
   * floor at the eye height the camera has when it comes on (see Physics);
   * flying, only stopped by walls. The scene's collision is built from its
   * splats the first time it's needed, in a worker (about a second per
   * million splats); `onCollision` says when it's ready.
   */
  setPhysics(on: boolean) {
    this.physics.enabled = on;
    if (on && this.collisionGrid) this.physics.measure();
    this.ensureCollision();
  }

  /**
   * How big you are, walking with physics: a multiple of the height the
   * camera was at when physics came on (default 1). Eye height, width, step
   * height, walking pace and jumps all scale with it (and the character);
   * the camera rises or sinks to the new height.
   */
  get bodySize() {
    return this.physics.size;
  }
  set bodySize(s: number) {
    this.physics.size = Math.min(Math.max(s, 0.01), 100);
    this.dirty = true;
  }

  /** Draw the collision voxels over the picture (for debugging): floors green, ceilings blue, walls grey. */
  get showCollision() {
    return this.collisionShown;
  }
  set showCollision(on: boolean) {
    this.collisionShown = on;
    this.dirty = true;
    this.ensureCollision();
  }

  /** The scene's collision, once built (see `setPhysics`). */
  get collision(): CollisionGrid | null {
    return this.collisionGrid;
  }

  /**
   * How the collision is built (see CollisionSettings). Changing it
   * rebuilds the collision if it's built or being built; the one there is
   * kept until the new one is ready.
   */
  get collisionSettings(): CollisionSettings {
    return { ...this.collisionSettingsValue };
  }
  setCollision(s: Partial<CollisionSettings>) {
    const next = { ...this.collisionSettingsValue, ...s };
    next.threshold = Math.min(Math.max(next.threshold, 0.01), 0.99);
    next.reach = Math.max(next.reach, 1);
    const was = this.collisionSettingsValue;
    if (next.threshold === was.threshold && next.reach === was.reach) return;
    this.collisionSettingsValue = next;
    if (this.collisionFrom) {
      this.collisionFrom = null;
      this.ensureCollision(true);
    }
  }

  /** Whether the collision is being built (or rebuilt: `collision` may still be the one before). */
  get collisionBuilding() {
    return !!this.collisionAbort;
  }

  /**
   * Build the collision for the current scene if physics or the debug view
   * wants it and it isn't built. `keep`: the settings changed, not the
   * scene; the collision there stays until the new one is ready.
   */
  private ensureCollision(keep = false) {
    const src = this.cleaned;
    if (!src || !(this.physics.enabled || this.collisionShown) || this.collisionFrom === src) return;
    this.collisionFrom = src;
    this.collisionAbort?.abort();
    const abort = (this.collisionAbort = new AbortController());
    if (!keep) {
      this.collisionGrid = this.physics.grid = null;
      this.overlay.set(null);
    }
    this.onCollision?.(null);
    // The scene itself: not its environment, nor its back layer, but for
    // the far surroundings out to `reach` times the scene's core (the
    // back layer within the core is haze and floaters).
    const { data, back } = src;
    const use = new Uint8Array(data.count);
    const end = data.count - (data.environment ?? 0);
    const { threshold, reach } = this.collisionSettingsValue;
    const st = this.stats;
    const c = st?.center ?? [0, 0, 0], r0 = st?.coreRadius ?? Infinity, r1 = r0 * reach;
    const p = data.positions;
    let far = 0;
    for (let i = 0; i < end; i++) {
      if (!back || back[i] !== 1) { use[i] = 1; continue; }
      const d = Math.hypot(p[i * 3] - c[0], p[i * 3 + 1] - c[1], p[i * 3 + 2] - c[2]);
      use[i] = d > r0 && d <= r1 ? 1 : 0;
      far += use[i];
    }
    // The surroundings count only joined to the scene: the ground running
    // out to the hills, not the clouds.
    const core = far && st ? { center: st.center, radius: r0 } : undefined;
    buildCollision(data, use, { threshold, core, signal: abort.signal }).then((grid) => {
      if (this.disposed || this.collisionFrom !== src || this.collisionAbort !== abort) return;
      this.collisionAbort = null;
      this.collisionGrid = this.physics.grid = grid;
      this.overlay.set(grid);
      // (A rebuild keeps the height the body was measured at.)
      if (this.physics.enabled && (!keep || this.physics.eyeHeight === null)) this.physics.measure();
      this.character.reset();
      this.dirty = true;
      this.onCollision?.(grid);
    }, (e) => {
      if (this.collisionAbort === abort) this.collisionAbort = null;
      if ((e as Error).name !== 'AbortError') console.error(e);
    });
  }

  dispose() {
    this.collisionAbort?.abort();
    this.overlay.dispose();
    super.dispose();
  }
}
