/**
 * monet's viewer: sploot's, with physics (walking on the scene's collision,
 * see physics.ts and collision.ts) and a third-person camera that follows a
 * character (see character.ts).
 *
 * Physics walks the controls' camera as before: it's the character's eyes.
 * In first person the picture is drawn from there. In third person it's
 * drawn from a camera on a boom behind the head, at about its height, turned as the
 * controls turn (drag or move the mouse to swing it round); whatever's
 * between it and the character fades (see seeThrough) rather than the camera
 * coming in past it. The character stands under the eyes.
 */
import { SplootViewer, cross, lookAt, normalize, type CastShadow, type CastShadowBlend, type LoadOptions, type SplatData, type ViewerOptions, type Vec3 } from 'sploot';
import { buildCollision, defaultCollision, splatSize, type CollisionGrid, type CollisionSettings } from './collision';
import { Physics } from './physics';
import { DEFAULT_PACE, HERO_HEIGHT } from './locomotion';
import { Character } from './character';
import { hikerClips } from './humanoid';
import { ANIMATION_SETS, FEY_MOVES, retargetClips, type ClipPick } from './retarget';
import type { Clip, SkinnedModel } from './rig';
import { loadGltf } from './gltf';
import { VoxelOverlay, WebGPUVoxels } from './voxels';
import { ColourVolume, PictureSides, WebGPUSides } from './sidelight';
import { SHADOW_MAP_SIZE } from './skinned';

/**
 * The wall beam's rays (see wallClear), across and up, in units of 0.45 eye
 * heights: the boom's, eight round it, and a pair twice as far out to each
 * side (the last four), which a wall must reach and a column, however thick, doesn't.
 */
const WALL_BEAM = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.71, 0.71], [-0.71, 0.71], [0.71, -0.71], [-0.71, -0.71],
  [1.8, 0.4], [2.2, -0.4], [-1.8, 0.4], [-2.2, -0.4]] as const;
/** The far side rays' places in WALL_BEAM, a pair each side, staggered across and up (either will do: one may find a gap between blocks). */
const WALL_FAR = [[9, 10], [11, 12]];
/** How many of the inner nine must meet one plane for it to be a wall (and one of each far pair). */
const WALL_RAYS = 7;
/** How many things in front of a wall the beam goes through, the nearest each time (leaves take a few). */
const WALL_LAYERS = 12;
/** How long (ms) the boom stays pulled in after what pulled it in is gone, before easing back out: so rough stone and gaps don't make it dart in and out. */
const BOOM_RELEASE_MS = 300;
/** How long (s, roughly) the boom takes to come in to a wall or the ground, and to go back out. */
const BOOM_IN = 0.12;
const BOOM_OUT = 0.35;
/** How long (s, roughly) the camera's pivot takes to catch up with her: across, and up and down (see followPivot). */
const PIVOT_ACROSS = 0.08;
const PIVOT_UP = 0.2;

/**
 * One step of a critically damped spring from `x` toward `target` (with
 * velocity `v`) over `dt` seconds, settling in about `time`: as Unity's
 * SmoothDamp (Game Programming Gems 4, 1.10). Returns the new value and velocity.
 */
function smoothDamp(x: number, target: number, v: number, time: number, dt: number): [number, number] {
  const omega = 2 / Math.max(time, 1e-4), k = omega * dt;
  const e = 1 / (1 + k + 0.48 * k * k + 0.235 * k * k * k);
  const change = x - target, temp = (v + omega * change) * dt;
  let nv = (v - omega * temp) * e, nx = target + (change + temp) * e;
  // No overshooting the target.
  if ((target - x > 0) === (nx > target)) { nx = target; nv = 0; }
  return [nx, nv];
}

export type CameraView = 'first' | 'third';
/** What a retargeted character does that's picked from MonetViewer.MOVES. */
export type MoveKind = 'idle' | 'walk' | 'run' | 'jump';
/** One of MonetViewer.MOVES: a library's clips (as ClipPicks), and how much faster than keyed it plays (a walk or a run). */
export interface Move { set: keyof typeof ANIMATION_SETS; picks: ClipPick[]; playback?: number; label: string; title: string }

/**
 * The shadow the character casts on the scene (see MonetViewer.shadow), from
 * a light far off (a sun) wherever it's put; sizes in its heights.
 */
export interface ShadowStyle {
  on: boolean;
  /** Its colour, '#rrggbb'. */
  color: string;
  blend: CastShadowBlend;
  /** How strong it is (0-1). */
  strength: number;
  /** Where the light is: which way round the up, degrees (fixed in the scene), and how high over the horizon, degrees. */
  direction: number;
  elevation: number;
  /** How wide the light looks, degrees across: 0 for a point, a hard edge; wider, softer the further the shadow falls from her. */
  lightSize: number;
  /** How far past her it reaches, in her heights (it fades out over the second half). */
  reach: number;
  /** How much lighter it gets the further it falls from her, by where her head's shadow falls (0-1): darkest at her feet. */
  fade: number;
}

export const defaultShadow: ShadowStyle = {
  on: true, color: '#7b6863', blend: 'multiply', strength: 0.63, direction: 157, elevation: 45, lightSize: 0, reach: 1.8, fade: 0.6,
};

/**
 * Where one of the things a scene needs is (see MonetViewer.loading):
 * waiting on another, loading (with how much, 0-1, where that's known),
 * ready, failed (with why), or off (the collision, without physics).
 */
export interface LoadPart {
  state: 'waiting' | 'loading' | 'ready' | 'failed' | 'off';
  progress?: number;
  /** Why it failed, or what it's doing (the scene, preparing its splats once they're in). */
  note?: string;
  /** When it started loading, and how long it took (ms). */
  since?: number;
  ms?: number;
}

/** The scene's splats, the character and the collision physics walks on. */
export interface LoadParts {
  scene: LoadPart;
  character: LoadPart;
  collision: LoadPart;
}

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
  /**
   * Called whenever the scene, the character or the collision starts
   * loading, gets further, is ready or fails (see `loading`); `ready`: all
   * three are in, so the camera moves (see `ready`).
   */
  onLoading?: (parts: LoadParts, ready: boolean) => void;
  /**
   * The boom's length, in eye heights (the wheel, a trackpad's pinch or
   * scroll, or a touch pinch change it in third person, between boomMin and
   * boomMax), its height over the eyes, and how far the camera tips down
   * from where the controls look (radians).
   */
  boom = 3;
  boomMin = 0.3;
  boomMax = 8.4;
  boomRise = 0.05;
  boomTilt = 0.04;
  /** How much of their opacity what's between the camera and the character keeps (third person). */
  seeThroughOpacity = 0.12;
  /**
   * Walls stop the third-person camera (see wallClear): a broad, steep, flat
   * surface between her and the camera (a wall, a cliff face, a hedge, a
   * house) brings it in in front of it. A trunk, branches and leaves don't:
   * they're faded (seeThrough). Default on.
   */
  wallCollision = true;
  /**
   * The boom as it's drawn, world units: the boom's length, or shorter
   * where the ground's in the way (see boomClear), easing back out when
   * it's clear; and when it was last set (ms).
   */
  private boomShown: number | null = null;
  private boomAt = 0;
  /** Since when (ms) the boom has been free to go further out than it's shown (see BOOM_RELEASE_MS). */
  private boomClearSince: number | null = null;
  /** How fast the boom's shown length is changing (world units a second; see smoothDamp). */
  private boomVel = 0;
  /** Where the third-person camera's pivot is, and how fast it's moving (see followPivot). */
  private pivotShown: Vec3 | null = null;
  private pivotVel: Vec3 = [0, 0, 0];
  /** The shadow the character casts on the scene's splats (third person). */
  shadow: ShadowStyle = { ...defaultShadow };

  private viewMode: CameraView;
  private collisionGrid: CollisionGrid | null = null;
  /** The cleaned splats the collision is (being) built from. */
  private collisionFrom: object | null = null;
  /** Stops the build in progress (when another replaces it). */
  private collisionAbort: AbortController | null = null;
  private collisionSettingsValue: CollisionSettings = { ...defaultCollision };
  private collisionShown = false;
  /** Whether the collision being built makes its mesh (see showCollision). */
  private collisionMeshing = false;
  private overlay: VoxelOverlay | null = null;
  private voxels = new WebGPUVoxels();
  private gpuSides: WebGPUSides | null = null;
  /** The view the last frame was drawn from. */
  private lastView: Float32Array | null = null;
  /** The character's CPU time in the frames of the last second (its animation and bones): when, and ms. */
  private characterTimes: { at: number; ms: number }[] = [];
  /** The scene's colours, binned, for the character's side lights (see sidelight.ts), and the splats it was built from. */
  private colours: ColourVolume | null = null;
  /** The picture, shrunk and read back, for the side lights' other source (see sidelight.ts). */
  private sides: PictureSides | null = null;
  private coloursFrom: object | null = null;
  /** The scene's and the character's loads (the collision's is read off the build, see `loading`). */
  private sceneLoad: LoadPart = { state: 'waiting' };
  private characterLoad: LoadPart = { state: 'waiting' };
  /** When the collision being built started, how long the last took, and why the last failed. */
  private collisionSince = 0;
  private collisionMs = 0;
  private collisionError: string | null = null;
  /**
   * The collision of just the splats round the camera, built first to
   * measure the floor under it (see measureFirst), for the view until the
   * whole scene's is in; and the cleaned splats the floor's been looked for
   * in (so the view's known), and measured in.
   */
  private nearGrid: CollisionGrid | null = null;
  private floorFrom: object | null = null;
  private measuredIn: object | null = null;
  /**
   * Settles a moment after the latest `load` is done: whoever loaded the
   * scene has placed the camera at its start by then (see measureFirst).
   */
  private placed: Promise<void> = Promise.resolve();

  constructor(opts: MonetOptions = {}) {
    // Sorted on the GPU, in the frame: the order is always the frame's own,
    // so turning fast never puts strokes from behind the character over it
    // (the worker's order comes a sort later).
    super({ sort: 'gpu', ...opts });
    this.viewMode = opts.view ?? 'third';
    this.physics = new Physics(this.controls);
    this.controls.collide = (from, to) => this.physics.resolve(from, to);
    this.setupOverlay();
    this.character.layer.visible = false;
    this.addLayer(this.character.layer);
    this.setZoom();
    this.loadChanged();
  }

  /**
   * Where the scene, the character and the collision are. The camera
   * doesn't move (nor look, jump or zoom) until all three are in: walking
   * before the floor's there would drop her through it, and the body is
   * measured where the camera stands when the collision's ready. One that
   * failed doesn't hold it up; nor does a character or collision being
   * swapped for another while the one before is still there.
   */
  get loading(): LoadParts {
    const scene = { ...this.sceneLoad };
    let collision: LoadPart;
    if (scene.state !== 'ready') collision = { state: scene.state === 'failed' ? 'off' : 'waiting', note: 'for the scene' };
    else if (this.collisionAbort) collision = { state: 'loading', since: this.collisionSince, note: this.collisionGrid ? 'rebuilding' : undefined };
    else if (this.collisionGrid) collision = { state: 'ready', ms: this.collisionMs };
    else if (this.collisionError) collision = { state: 'failed', note: this.collisionError };
    else if (!this.physics.enabled) collision = { state: 'off', note: 'physics is off' };
    else collision = { state: 'waiting', note: 'for the scene' };
    if (!this.physics.enabled && collision.state !== 'failed') collision = { ...collision, state: 'off', note: 'physics is off' };
    return { scene, character: { ...this.characterLoad }, collision };
  }

  /** Whether the scene, the character and the collision are in, so the camera can move (see `loading`). */
  get ready(): boolean {
    const { scene, character, collision } = this.loading;
    const pending = (p: LoadPart) => p.state === 'waiting' || p.state === 'loading';
    return !pending(scene) && !(pending(character) && !this.characterLoaded) && !(pending(collision) && !this.collisionGrid);
  }

  /**
   * Whether the view's where it will be once all's in: the scene's loaded,
   * and (with physics) the floor under the camera found, so the boom behind
   * her is as long as it'll be (see measureFirst). Until then there's
   * nothing right to show (the page holds the picture back).
   */
  get viewSettled(): boolean {
    const s = this.sceneLoad.state;
    if (s === 'waiting' || s === 'loading') return false;
    if (s === 'failed' || !this.physics.enabled) return true;
    return !!this.collisionGrid || !!this.collisionError || (!!this.cleaned && this.floorFrom === this.cleaned);
  }

  /** Let the camera move or not by `ready`, show her once it can, and say where everything is. */
  private loadChanged() {
    const ready = this.ready;
    if (this.controls.enabled !== ready) this.controls.enabled = ready;
    this.showCharacter();
    this.onLoading?.(this.loading, ready);
  }

  /** The character's in the picture in third person, once all's in (not dropped in while the floor's still being built). */
  private showCharacter() {
    const on = this.viewMode === 'third' && this.characterLoaded && this.ready;
    if (this.character.layer.visible === on) return;
    this.character.layer.visible = on;
    this.layerChanged();
  }

  /**
   * Say where the next scene is before its splats start loading: finding
   * it (`note` saying what's being done: a SuperSplat scene's files, say),
   * or failed there (`error`). The camera's held as for a load, and a load
   * still going for the scene before no longer says how it went.
   */
  findingScene(note: string, error?: string) {
    this.placed = Promise.resolve();
    this.sceneLoad = error ? { state: 'failed', note: error } : { state: 'loading', note, since: performance.now() };
    this.loadChanged();
  }

  /** Load the scene's splats (see SplootViewer.load); the camera's held until it, the character and the collision are in. */
  async load(src: string | Blob | ArrayBuffer, opts: LoadOptions = {}): Promise<SplatData> {
    const since = performance.now();
    let place = () => {};
    const placed = this.placed = new Promise<void>((r) => (place = () => setTimeout(r, 0)));
    this.sceneLoad = { state: 'loading', progress: 0, since };
    this.loadChanged();
    const mine = () => placed === this.placed && !this.disposed;
    try {
      const data = await super.load(src, {
        ...opts,
        onProgress: (l, t) => {
          opts.onProgress?.(l, t);
          if (!mine()) return;
          // (Once it's all in, it's cleaned up and put on the GPU.)
          const progress = t ? Math.min(l / t, 1) : undefined;
          this.sceneLoad = { state: 'loading', progress, since, note: progress === 1 ? 'preparing' : undefined };
          this.loadChanged();
        },
      });
      if (mine()) {
        this.sceneLoad = { state: 'ready', ms: performance.now() - since };
        this.loadChanged();
      }
      return data;
    } catch (e) {
      if (mine()) {
        this.sceneLoad = { state: 'failed', note: (e as Error).message };
        this.loadChanged();
      }
      throw e;
    } finally {
      place();
    }
  }

  /** In third person the wheel and pinch change the boom's length (in first person they move, as in sploot). */
  private setZoom() {
    this.controls.zoom = this.viewMode === 'third' ? (by) => {
      this.boom = Math.min(Math.max(this.boom * Math.exp(-by), this.boomMin), this.boomMax);
      this.dirty = true;
    } : null;
  }

  // --- The camera.

  /** First or third person. */
  get view(): CameraView {
    return this.viewMode;
  }
  set view(v: CameraView) {
    if (v === this.viewMode) return;
    this.viewMode = v;
    // Into third person: the camera starts where it belongs, not gliding from where it was last.
    this.pivotShown = null;
    this.boomShown = null;
    this.boomVel = 0;
    this.boomClearSince = null;
    this.showCharacter();
    this.setZoom();
    this.layerChanged();
  }

  /** The eye height the body (and the character) is sized to: physics', or a share of the orbit distance until it's measured. */
  private get eyeHeight() {
    return this.physics.eyeHeight ?? this.controls.distance * 0.2;
  }

  protected step(dt: number, now: number) {
    const before = this.physics.crouch;
    this.physics.step(dt);
    if (this.physics.crouch !== before) this.dirty = true;
    const c = this.controls, up = normalize(c.up), h = this.eyeHeight;
    const eye = c.eye();
    const { forward } = c.levelAxes();
    const { motion, metre, clearance, groundedTime, landingSpeed, runningLanding } = this.physics;
    const t0 = performance.now();
    const moved = this.character.update(dt, {
      feet: [eye[0] - up[0] * h, eye[1] - up[1] * h, eye[2] - up[2] * h],
      up,
      height: h / this.character.eye,
      walkSpeed: motion.walkSpeed * metre,
      runSpeed: motion.runSpeed * metre,
      sprintSpeed: motion.sprintSpeed * metre,
      motion: c.driven ? motion : undefined, crouch: this.physics.crouch, sliding: this.physics.sliding,
      clearance, groundedTime, landingSpeed, runningLanding,
      inAir: this.physics.inAir,
    }, forward);
    const t1 = performance.now();
    const times = this.characterTimes;
    times.push({ at: t1, ms: t1 - t0 });
    while (times[0].at < t1 - 1000) times.shift();
    if (moved && this.viewMode === 'third') this.layerChanged();
    // Whatever's between the camera and the character fades: in the cone
    // from the camera to a circle round its middle, the whole figure wide,
    // up to a little short of it (what it stands on and next to stays).
    const H = h / this.character.eye - this.physics.crouchDrop, m = h - H / 2;
    const mid: Vec3 = [eye[0] - up[0] * m, eye[1] - up[1] * m, eye[2] - up[2] * m];
    const shown = this.character.layer.visible;
    this.seeThrough = shown ? { to: mid, radius: H * 0.6, stop: H * 0.55, opacity: this.seeThroughOpacity } : null;
    this.castShadow = shown ? this.shadowFrom(mid, up, H) : null;
    if (shown) this.lightSides(dt, mid, up, H);
    void now;
  }

  /**
   * The character's side lights this frame (see SkinnedLayer.sideLight):
   * the colour seen to her left and to her right, as the camera faces,
   * level, and above her: on the picture beside her (`'picture'`), or in the scene's
   * splats from her middle out to `reach` times her height (`'scene'`);
   * eased toward over a quarter of a second, so walking past a tree
   * brightens her side rather than flashing it. Redrawn while they change.
   */
  private lightSides(dt: number, mid: Vec3, up: Vec3, H: number) {
    const layer = this.character.layer, sl = layer.sideLight;
    if (!sl.on) return;
    const over = sl.lights.overhead.on;
    const { right } = this.controls.levelAxes();
    const r = normalize(right), l: Vec3 = [-r[0], -r[1], -r[2]];
    let seen: (Vec3 | null)[];
    if (sl.source === 'picture') {
      const sides = this.gpuSides ?? this.sides, view = this.lastView;
      if (!sides || !view) return;
      if (sides instanceof PictureSides) sides.poll();
      // Her middle and height on the picture, as shares of its height (x from its left, y from its top).
      const { width, height } = this.canvas, aspect = width / height, proj = this.controls.projection(aspect);
      const onPicture = (p: Vec3): [number, number] | null => {
        const v = [0, 1, 2, 3].map((i) => view[i] * p[0] + view[4 + i] * p[1] + view[8 + i] * p[2] + view[12 + i]);
        const c = [0, 1, 3].map((i) => proj[i] * v[0] + proj[4 + i] * v[1] + proj[8 + i] * v[2] + proj[12 + i] * v[3]);
        if (c[2] <= 1e-6) return null;
        return [(c[0] / c[2] * 0.5 + 0.5) * aspect, 0.5 - (c[1] / c[2]) * 0.5];
      };
      const m = onPicture(mid), top = onPicture([mid[0] + up[0] * H / 2, mid[1] + up[1] * H / 2, mid[2] + up[2] * H / 2]);
      if (!m || !top) return;
      const tall = 2 * Math.hypot(top[0] - m[0], top[1] - m[1]), sigma = tall * 0.25 * Math.max(sl.spread, 0.05);
      // (Her half-width about a fifth of her height: her shoulders, her coat's sleeves.)
      seen = [sides.side(m[0], m[1], tall * 0.2, sigma, -1), sides.side(m[0], m[1], tall * 0.2, sigma, 1),
        over ? sides.above(m[0], m[1] - tall / 2, sigma) : null];
    } else {
      const src = this.cleaned;
      if (!src) return;
      if (this.coloursFrom !== src) {
        this.coloursFrom = src;
        const { data } = src, st = this.stats;
        this.colours = new ColourVolume(data, data.count - (data.environment ?? 0), st ? { center: st.center, radius: st.coreRadius } : undefined);
      }
      const vol = this.colours!;
      const reach = Math.max(sl.reach, 0.1) * H;
      // (From a little out from her middle, past her own width.)
      const out = (d: Vec3): Vec3 => [mid[0] + d[0] * H * 0.15, mid[1] + d[1] * H * 0.15, mid[2] + d[2] * H * 0.15];
      seen = [vol.side(out(l), l, up, reach), vol.side(out(r), r, up, reach),
        // (Overhead: from the top of her head, up.)
        over ? vol.side([mid[0] + up[0] * H * 0.55, mid[1] + up[1] * H * 0.55, mid[2] + up[2] * H * 0.55], up, r, reach) : null];
    }
    const lit = layer.sideLit, k = 1 - Math.exp(-dt / 0.25);
    let change = 0;
    for (let i = 0; i < 3; i++) {
      const c = lit.colors[i], to = seen[i];
      if (!to) continue;
      for (let j = 0; j < 3; j++) {
        const next = c[j] + (to[j] - c[j]) * k;
        change = Math.max(change, Math.abs(next - c[j]));
        c[j] = next;
      }
    }
    lit.dirs = [l, r, [...up]];
    if (change > 0.002) this.layerChanged();
  }

  /**
   * The shadow the character casts this frame: her depth drawn from the
   * light (see SkinnedLayer.shadowMap) in a box round her middle `mid`,
   * wide enough for her arms out, and deep enough to reach `reach` of her
   * heights past her; the scene's splats behind her in it are shaded.
   * Null when it's off, or until the map's first drawn.
   */
  private shadowFrom(mid: Vec3, up: Vec3, H: number): CastShadow | null {
    const sh = this.shadow, layer = this.character.layer;
    if (!sh.on || !(sh.strength > 0)) {
      layer.shadowMatrix = null;
      return null;
    }
    // Toward the light: round the up in a frame fixed in the scene, and up over the horizon.
    const e1 = normalize(cross(up, Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const e2 = cross(up, e1);
    const az = (sh.direction * Math.PI) / 180, el = (Math.min(Math.max(sh.elevation, 1), 90) * Math.PI) / 180;
    const ca = Math.cos(az) * Math.cos(el), sa = Math.sin(az) * Math.cos(el), se = Math.sin(el);
    const L: Vec3 = [ca * e1[0] + sa * e2[0] + se * up[0], ca * e1[1] + sa * e2[1] + se * up[1], ca * e1[2] + sa * e2[2] + se * up[2]];
    // Looking along the light from a height in front of her middle, out to
    // past her by the reach; half a height and a bit each way across.
    const half = 0.7 * H, far = H * (2 + Math.max(sh.reach, 0.05));
    const from: Vec3 = [mid[0] + L[0] * H, mid[1] + L[1] * H, mid[2] + L[2] * H];
    const view = lookAt(from, mid, Math.abs(L[0] * up[0] + L[1] * up[1] + L[2] * up[2]) > 0.99 ? e1 : up);
    const proj = new Float32Array(16);
    proj[0] = 1 / half; proj[5] = 1 / half; proj[10] = -2 / far; proj[14] = -1; proj[15] = 1;
    const matrix = multiply(proj, view);
    layer.shadowMatrix = matrix;
    const map = layer.shadowMap;
    // (Drawn with the next frame; then it's cast.)
    if (!map && this.backend === 'webgl2') { this.layerChanged(); return null; }
    const hex = parseInt(sh.color.slice(1), 16) || 0;
    return {
      map, matrix, depth: far, width: 2 * half,
      color: [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255],
      blend: sh.blend,
      strength: sh.strength,
      softness: Math.tan((Math.min(Math.max(sh.lightSize, 0), 120) * Math.PI) / 360),
      reach: Math.max(sh.reach, 0.05) * H,
      fade: sh.fade,
      // Lightest under her head: its gap down the light to the ground.
      fadeOver: H / Math.sin(el),
      // (Two texels' worth: the depth's steps across a slope of her.)
      bias: (4 * half) / SHADOW_MAP_SIZE,
    };
  }


  /** The character's CPU time per frame (its animation and bones), ms, averaged over the last second; null before a frame. */
  get characterMs(): number | null {
    const t = this.characterTimes;
    return t.length ? t.reduce((a, s) => a + s.ms, 0) / t.length : null;
  }

  protected viewMatrix(): Float32Array {
    if (this.viewMode === 'third') return (this.lastView = this.thirdPerson());
    const view = this.controls.view(), drop = this.physics.crouchDrop;
    if (drop) {
      const [x, y, z] = normalize(this.controls.up);
      for (let i = 0; i < 3; i++) view[12 + i] += drop * (view[i] * x + view[4 + i] * y + view[8 + i] * z);
    }
    return (this.lastView = view);
  }

  /** The third-person view: from the boom behind the eyes, looking the way the controls look. */
  private thirdPerson(): Float32Array {
    const c = this.controls, v = c.view();
    const up = normalize(c.up), h = this.eyeHeight;
    const eye = c.eye();
    const fwd: Vec3 = [-v[2], -v[6], -v[10]];
    const lift = this.boomRise * h - this.physics.crouchDrop;
    const now = performance.now(), dt = Math.min((now - this.boomAt) / 1000, 0.1);
    this.boomAt = now;
    // What the camera turns round: over her eyes, following her on a spring
    // (see followPivot), so her steps, landings and stops don't jolt it.
    const pivot = this.followPivot([eye[0] + up[0] * lift, eye[1] + up[1] * lift, eye[2] + up[2] * lift], up, h, dt);
    const want = this.boomClear(pivot, fwd, up, this.boom * h);
    // Smoothly, in and out: a critically damped spring (no jumps, no sudden
    // starts or stops), quick coming in (BOOM_IN) and slower going out
    // (BOOM_OUT), which waits until it's been clear a moment (BOOM_RELEASE_MS),
    // so rough stone and gaps don't make it dart in and out.
    let b = this.boomShown;
    if (b === null) {
      b = want;
      this.boomVel = 0;
    } else {
      if (want <= b) this.boomClearSince = null;
      else this.boomClearSince ??= now;
      const hold = want > b && now - this.boomClearSince! < BOOM_RELEASE_MS;
      const target = hold ? b : want;
      [b, this.boomVel] = smoothDamp(b, target, this.boomVel, target < b ? BOOM_IN : BOOM_OUT, dt);
    }
    if (Math.abs(want - b) > 1e-4 * h || Math.abs(this.boomVel) > 1e-3 * h) this.dirty = true;
    else { b = want; this.boomVel = 0; }
    this.boomShown = b;
    const at: Vec3 = [pivot[0] - fwd[0] * b, pivot[1] - fwd[1] * b, pivot[2] - fwd[2] * b];
    // Tipped down a touch, the head about level with it (the figure in the picture's lower half).
    const t = Math.tan(this.boomTilt);
    return lookAt(at, [0, 1, 2].map((i) => at[i] + fwd[i] - up[i] * t) as Vec3, up);
  }

  /**
   * The third-person camera's pivot, following `target` (over her eyes) on
   * critically damped springs: across, quickly (PIVOT_ACROSS), so it keeps
   * close but starts and stops with her gently; up and down more slowly
   * (PIVOT_UP), so steps, landings and the bumps of rough ground don't jolt
   * the view. A jump of more than a few heights (a new scene, a reset) is
   * followed at once.
   */
  private followPivot(target: Vec3, up: Vec3, h: number, dt: number): Vec3 {
    const p = this.pivotShown;
    const far = p && Math.hypot(target[0] - p[0], target[1] - p[1], target[2] - p[2]) > 3 * h;
    if (!p || far || dt <= 0) {
      this.pivotShown = [...target] as Vec3;
      this.pivotVel = [0, 0, 0];
      return target;
    }
    // Up and down: along `up`; across: the rest.
    const along = (a: Vec3) => a[0] * up[0] + a[1] * up[1] + a[2] * up[2];
    const vNow = along(p), vWant = along(target), vVel = along(this.pivotVel);
    const [vNext, vNextVel] = smoothDamp(vNow, vWant, vVel, PIVOT_UP, dt);
    const out: Vec3 = [0, 0, 0], vel: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const a = p[i] - up[i] * vNow, b = target[i] - up[i] * vWant, va = this.pivotVel[i] - up[i] * vVel;
      const [x, vx] = smoothDamp(a, b, va, PIVOT_ACROSS, dt);
      out[i] = x + up[i] * vNext;
      vel[i] = vx + up[i] * vNextVel;
    }
    this.pivotShown = out;
    this.pivotVel = vel;
    if (Math.hypot(target[0] - out[0], target[1] - out[1], target[2] - out[2]) > 1e-4 * h) this.dirty = true;
    return out;
  }

  /**
   * How long the boom from `pivot` (back along `fwd`) can be, up to `max`,
   * before the camera, as round as the body (see Physics.radius), would
   * be in the ground: the first point along it, under the pivot (swung
   * down toward the ground), that's nearer the ground under it than that,
   * or under it (see CollisionGrid.groundBelow, the middle of nine columns
   * round it); and with wallCollision, before a wall (see wallClear). A
   * branch round the camera, or a tree in the way, is seen through (see
   * seeThrough), not dodged.
   */
  private boomClear(pivot: Vec3, fwd: Vec3, up: Vec3, max: number): number {
    const g = this.collisionGrid ?? this.nearGrid, h = this.physics.eyeHeight;
    if (!g || !h) return max;
    const r = this.physics.radius(g);
    const ground = this.groundClear(g, pivot, fwd, up, max, h, r);
    if (!this.wallCollision) return ground;
    const wall = Math.min(ground, this.wallClear(g, pivot, fwd, up, ground, h, r));
    return this.massClear(g, pivot, fwd, up, wall, h, r);
  }

  /**
   * The boom `max` long, unless that puts the camera inside a broad mass of
   * the scene (a rubble heap, a raised platform, a hillside rising past her
   * head): rough and sloping, they're neither the ground under the boom
   * (groundClear) nor a flat steep wall (wallClear), so the camera would end
   * up buried in them. Then it comes back along the boom to just in front of
   * the mass. Broad: solid on most of a ring round the camera, half an eye
   * height `h` out; a column or a post is solid only close by, and the
   * camera passes through it (it's faded, see seeThrough).
   */
  private massClear(g: CollisionGrid, pivot: Vec3, fwd: Vec3, up: Vec3, max: number, h: number, r: number): number {
    const at = (s: number): Vec3 => [pivot[0] - fwd[0] * s, pivot[1] - fwd[1] * s, pivot[2] - fwd[2] * s];
    const end = at(max);
    if (!g.inSmoothSolid(end)) return max;
    const side = normalize(cross(up, Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), ahead = cross(up, side);
    let solid = 0;
    for (let k = 0; k < 12; k++) {
      const t = (k * Math.PI) / 6, o = 0.5 * h;
      const p: Vec3 = [0, 1, 2].map((i) => end[i] + (side[i] * Math.cos(t) + ahead[i] * Math.sin(t)) * o) as Vec3;
      if (g.inSmoothSolid(p)) solid++;
    }
    if (solid < 7) return max;
    // Back toward her to where the mass begins (a voxel at a time, then halved), less the camera's radius.
    const step = g.voxel;
    let s = max;
    while (s > 0 && g.inSmoothSolid(at(s))) s -= step;
    if (s <= 0) return 0;
    let inside = Math.min(max, s + step);
    for (let k = 0; k < 6; k++) {
      const m = (s + inside) / 2;
      if (g.inSmoothSolid(at(m))) inside = m; else s = m;
    }
    return Math.max(0, s - r);
  }

  /**
   * How far back along the boom (from `pivot`, against `fwd`, up to `max`)
   * the camera can go before a wall, less the camera's radius `r`.
   *
   * Thirteen rays go back together, the boom's, eight round it 0.45 eye
   * heights `h` out (across, up and down, and on the diagonals), and a pair
   * twice as far out to each side: a beam the camera's way. The nearest surface they meet (the hits from its depth to
   * two widths past it, so a wall up to 63° off square) is a wall if at
   * least seven of the inner nine meet it on one flat plane (to a voxel or
   * so: old stone is rough), spread across and up and down, one of each
   * far pair does too (a wall is wider than a column, which would otherwise count where
   * the boom meets its middle and not its sides), and the plane is steep. Then the camera stops where the boom's own line meets that plane,
   * through a gap in it (a window, a gap between blocks) as well as on it,
   * so it doesn't dart out through every gap. A trunk or column lets most
   * rays past, leaves scatter them, and a floor or slope is too flat (that's
   * groundClear's): the rays that met it go on through, to look for a wall
   * behind (up to WALL_LAYERS times).
   */
  private wallClear(g: CollisionGrid, pivot: Vec3, fwd: Vec3, up: Vec3, max: number, h: number, r: number): number {
    const dir: Vec3 = [-fwd[0], -fwd[1], -fwd[2]];
    const across = cross(dir, up);
    if (Math.hypot(...across) < 1e-3) return max;  // straight up or down: no walls that way
    const side = normalize(across), rise = cross(side, dir);
    const w = 0.45 * h, tol = Math.max(0.15 * w, 1.25 * g.voxel), step = g.voxel / 2;
    const reach = max + r + 5 * w;
    const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const at = (o: Vec3, t: number): Vec3 => [o[0] + dir[0] * t, o[1] + dir[1] * t, o[2] + dir[2] * t];
    const inside = (p: Vec3) => g.inSmoothSolid(p);
    const starts = WALL_BEAM.map(([a, b]) => [0, 1, 2].map((i) => pivot[i] + side[i] * a * w + rise[i] * b * w) as Vec3);
    type Hit = { t: number; p: Vec3 } | null;
    // A ray's next surface from depth u on. Starting in the solid at her head meets it there (a wall she's beside).
    const cast = (k: number, u: number): Hit => {
      const s = starts[k];
      if (u === 0 && inside(s)) return { t: 0, p: s };
      while (u < reach && inside(at(s, u))) u += step;
      if (u >= reach) return null;
      const t = g.raycast(at(s, u), dir, reach - u);
      return t === null ? null : { t: u + t, p: at(s, u + t) };
    };
    let hits: Hit[] = starts.map((_, k) => cast(k, 0));
    for (let layer = 0; layer < WALL_LAYERS; layer++) {
      const live = hits.flatMap((hit, k) => (hit ? [k] : []));
      if (!live.length) return max;
      const t0 = Math.min(...live.map((k) => hits[k]!.t));
      if (t0 > max + r) return max;
      const group = live.filter((k) => hits[k]!.t <= t0 + 5 * w);
      if (group.length >= WALL_RAYS + 2) {
        // The plane through them (least squares: the direction they spread
        // least in), fitted again to those near it, so a leaf in front of
        // the wall doesn't tip it; and the rays on it.
        const fit = (ks: number[]) => {
          const pts = ks.map((k) => hits[k]!.p);
          const m: Vec3 = [0, 1, 2].map((i) => pts.reduce((sum, p) => sum + p[i], 0) / pts.length) as Vec3;
          const c = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
          for (const p of pts) {
            const d = sub(p, m);
            for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) c[i][j] += d[i] * d[j];
          }
          const tr = c[0][0] + c[1][1] + c[2][2];
          let n: Vec3 = dir;
          for (let k = 0; k < 40; k++) n = normalize([0, 1, 2].map((i) => tr * n[i] - (c[i][0] * n[0] + c[i][1] * n[1] + c[i][2] * n[2])) as Vec3);
          const on = group.filter((k) => Math.abs(dot(sub(hits[k]!.p, m), n)) <= tol);
          return { m, n, on };
        };
        let plane = fit(group);
        for (let again = 0; again < 2 && plane.on.length >= 3 && plane.on.length < group.length; again++) {
          const next = fit(plane.on);
          if (next.on.length < plane.on.length) break;
          plane = next;
        }
        const { m, n, on } = plane;
        const has = (f: (o: readonly [number, number]) => boolean) => on.some((k) => f(WALL_BEAM[k]));
        const spread = has((o) => o[0] > 0.5) && has((o) => o[0] < -0.5) && has((o) => o[1] > 0.5) && has((o) => o[1] < -0.5);
        // Wide enough to be a wall, not a column: both far side rays on it too.
        const wide = WALL_FAR.every((pair) => pair.some((k) => on.includes(k)));
        const inner = on.filter((k) => k < 9).length;
        if (inner >= WALL_RAYS && wide && spread && Math.abs(dot(n, up)) < 0.6) {
          // Where the boom's own line meets it (through a gap too), or its own hit if that's nearer.
          const dn = dot(dir, n);
          let tc = Math.abs(dn) > 1e-6 ? dot(sub(m, pivot), n) / dn : t0;
          if (hits[0]) tc = Math.min(tc, hits[0].t);
          return Math.max(0, Math.min(max, tc - r));
        }
      }
      // Not a wall: the rays that met the nearest thing go on through it, to
      // what's behind; those already on something further back keep it.
      const near = t0 + 2 * tol;
      hits = hits.map((hit, k) => (hit && hit.t <= near ? cast(k, hit.t + step) : hit));
    }
    return max;
  }

  /** How far back the boom can go before the ground (see boomClear). */
  private groundClear(g: CollisionGrid, pivot: Vec3, fwd: Vec3, up: Vec3, max: number, h: number, r: number): number {
    // Two directions across the up, for the columns round each point.
    const side = normalize(cross(up, Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const ahead = cross(up, side);
    const blocked = (s: number) => {
      const p: Vec3 = [pivot[0] - fwd[0] * s, pivot[1] - fwd[1] * s, pivot[2] - fwd[2] * s];
      // How far under the pivot it is (over it, the ground's further off than her feet are).
      const below = (pivot[0] - p[0]) * up[0] + (pivot[1] - p[1]) * up[1] + (pivot[2] - p[2]) * up[2];
      if (below <= 0) return false;
      // The ground under it, from the pivot's height down past it (by her
      // height and more, to see under a branch to the ground): too near
      // over it, or under it. The middle of nine columns' (it and eight
      // round it, two radii out), as a body stands on what holds up most of
      // it: a trunk takes only a few; the ground, or a hill rising behind
      // her, most. (A column solid at her eyes, a trunk or a cliff, is a
      // wall: seen through.)
      const ds: number[] = [];
      for (let k = 0; k < 9; k++) {
        const t = (k * Math.PI) / 4, o = k === 8 ? 0 : 2 * r;
        const x = Math.cos(t) * o, y = Math.sin(t) * o;
        const from: Vec3 = [0, 1, 2].map((i) => p[i] + up[i] * below + side[i] * x + ahead[i] * y) as Vec3;
        ds.push(g.groundBelow(from, below + 2.5 * h) ?? Infinity);
      }
      ds.sort((a, b) => a - b);
      return ds[4] - below < r;
    };
    // Out along it a radius at a time to the first point too near, then halved down to a twentieth of one.
    let ok = 0;
    for (let s = Math.min(r, max); ; s = Math.min(s + r, max)) {
      if (blocked(s)) {
        let bad = s;
        while (bad - ok > r / 20) {
          const m = (ok + bad) / 2;
          if (blocked(m)) bad = m; else ok = m;
        }
        return ok;
      }
      ok = s;
      if (s >= max) return max;
    }
  }

  private setupOverlay() {
    if ('gl' in this.renderer) {
      this.overlay = new VoxelOverlay(this.renderer.gl);
      return;
    }
    this.voxels.dispose();
    this.gpuSides?.dispose();
    this.renderer.onFrame = (p, f, image) => {
      if (this.snapshotting) return;
      const sl = this.character.layer.sideLight;
      if (sl.on && sl.source === 'picture' && this.character.layer.visible)
        (this.gpuSides ??= new WebGPUSides()).capture(p, image);
      if (this.collisionShown) return this.voxels.draw(p, f, image, this.collisionGrid, this.controls.up);
    };
  }

  protected afterDraw() {
    // (The picture for the side lights, before any overlay goes on it.)
    const sl = this.character.layer.sideLight;
    if ('gl' in this.renderer && sl.on && sl.source === 'picture' && this.character.layer.visible && !this.snapshotting)
      (this.sides ??= new PictureSides(this.renderer.gl)).capture(this.canvas.width, this.canvas.height);
    if (!this.collisionShown || this.snapshotting || !this.lastView) return;
    const { width, height } = this.canvas;
    this.overlay?.draw(this.lastView, this.controls.projection(width / height), width, height, this.controls.up);
  }

  protected splatsChanged() {
    this.character.reset();
    this.ensureCollision();
  }

  /** Load Fey once per viewer, including simultaneous requests from the UI and callers. */
  loadCharacter(): Promise<void> {
    return this.characterPromise ??= this.loadFey();
  }

  private async loadFey() {
    const since = performance.now();
    this.characterLoad = { state: 'loading', since };
    this.loadChanged();
    try {
      const model = await loadGltf(`${import.meta.env.BASE_URL}characters/fey.glb`);
      if (this.disposed) return;
      const clips = await this.keyedClips(model);
      if (this.disposed) return;
      if (clips?.length) {
        model.clips = clips;
        this.retargeted = model;
      } else {
        model.clips = hikerClips(model) ?? [];
      }
      this.character.setModel(model);
      this.characterLoaded = true;
      this.paceTo(!!clips?.length);
      this.showCharacter();
      this.layerChanged();
    } catch (e) {
      this.characterPromise = undefined;
      if (!this.disposed) {
        this.characterLoad = { state: 'failed', note: (e as Error).message };
        this.loadChanged();
      }
      throw e;
    }
    this.characterLoad = { state: 'ready', ms: performance.now() - since };
    this.loadChanged();
  }

  /**
   * The hand-keyed moves to choose from, for each of standing, walking,
   * running and jumping: which library, which of its clips (as retargeted,
   * see ClipPick), and how much faster than keyed a walk or run plays
   * (Quaternius's easy stroll a little faster, to a walk's usual 1.8 steps
   * a second). The defaults are in
   * `moves`; where one's library isn't there, the first of its kind whose
   * library is.
   */
  static readonly MOVES: Record<MoveKind, Record<string, Move>> = {
    idle: {
      'iglesias-1': { set: 'iglesias', picks: [FEY_MOVES.idle], label: 'Iglesias', title: 'Kevin Iglesias\'s Idle01, its soft knees straightened a little, its feet lined up and its thumbs brought in' },
      'iglesias-2': { set: 'iglesias', picks: [{ name: 'idle', from: 'Idle02', straighten: 0.7, wrists: 0.6 }], label: 'Iglesias 2', title: 'Kevin Iglesias\'s Idle02, its soft knees straightened a little' },
      ual: { set: 'ual', picks: [{ name: 'idle', from: 'Idle_Loop' }], label: 'Quaternius', title: 'Quaternius\'s idle' },
    },
    walk: {
      iglesias: { set: 'iglesias', picks: [FEY_MOVES.walk], label: 'Iglesias', title: 'Kevin Iglesias\'s feminine walk, its shoulders turning and arms swinging 55% less' },
      ual: { set: 'ual', picks: [{ name: 'walk', from: 'Walk_Loop', gait: true }], playback: 1.2, label: 'Quaternius', title: 'Quaternius\'s easy stroll' },
    },
    run: {
      'iglesias-run': { set: 'iglesias', picks: [FEY_MOVES.run], label: 'Iglesias run', title: 'Kevin Iglesias\'s easy, even run, its arms swinging 30% less' },
      'iglesias-sprint': { set: 'iglesias', picks: [{ name: 'run', from: 'Sprint01', gait: true, wrists: 0.6 }], label: 'Iglesias sprint', title: 'Kevin Iglesias\'s fast, driving sprint' },
      'ual-jog': { set: 'ual', picks: [{ name: 'run', from: 'Jog_Fwd_Loop', gait: true }], label: 'Quaternius jog', title: 'Quaternius\'s upright jog' },
      'ual-sprint': { set: 'ual', picks: [{ name: 'run', from: 'Sprint_Loop', gait: true }], label: 'Quaternius sprint', title: 'Quaternius\'s full sprint' },
    },
    jump: {
      iglesias: { set: 'iglesias', picks: [FEY_MOVES.jump, FEY_MOVES.land], label: 'Iglesias', title: 'Kevin Iglesias\'s tuck jump and landing' },
      ual: { set: 'ual', picks: [{ name: 'air', from: 'Jump_Loop' }, { name: 'land', from: 'Jump_Land', lowest: true }], label: 'Quaternius', title: 'Quaternius\'s jump loop and landing crouch' },
    },
  };
  /** The moves picked: by default Iglesias's idle, walk, run and jump. */
  private moves: Record<MoveKind, string> = { idle: 'iglesias-1', walk: 'iglesias', run: 'iglesias-run', jump: 'iglesias' };
  /** Which of MOVES a retargeted character stands, walks, runs or jumps with. */
  getMove(kind: MoveKind) {
    return this.moves[kind];
  }
  setMove(kind: MoveKind, key: string) {
    if (key === this.moves[kind] || !MonetViewer.MOVES[kind][key]) return;
    this.moves[kind] = key;
    const model = this.retargeted;
    if (!model) return;
    const want = { ...this.moves };
    this.keyedClips(model).then((clips) => {
      const same = (Object.keys(want) as MoveKind[]).every((k) => want[k] === this.moves[k]);
      if (this.disposed || this.retargeted !== model || !same || !clips?.length) return;
      model.clips = clips;
      this.character.setModel(model);
      this.paceTo(true);
      this.layerChanged();
    });
  }
  /** The model whose clips were retargeted here (and are again when a move changes). */
  private retargeted: SkinnedModel | null = null;
  private characterPromise?: Promise<void>;
  /** Whether a character's been put on (until then none is drawn, so it casts no shadow). */
  private characterLoaded = false;

  /** How much of Fey’s resting back arch to straighten when retargeting a move. */
  straightenBack = 0.4;

  /**
   * The hand-keyed clips, retargeted onto `model` (null if it isn't rigged
   * to monet's joint names, or there are none to be had): each move as
   * picked, falling back to the first available move of its kind.
   */
  private async keyedClips(model: SkinnedModel): Promise<Clip[] | null> {
    const clips: Clip[] = [];
    const extra = (['leap', 'air'] as const).map(async name => {
      const library = await this.animationLibrary(name);
      const set = ANIMATION_SETS[name];
      return library && retargetClips(library, model, set.clips, set.bones, this.straightenBack);
    });
    this.walkPlayback = this.runPlayback = 1;
    for (const kind of ['idle', 'walk', 'run', 'jump'] as MoveKind[]) {
      const choices = MonetViewer.MOVES[kind];
      for (const key of [this.moves[kind], ...Object.keys(choices)]) {
        const move = choices[key], lib = await this.animationLibrary(move.set);
        const got = lib && retargetClips(lib, model, move.picks, ANIMATION_SETS[move.set].bones, this.straightenBack);
        if (!got?.length) continue;
        clips.push(...got);
        if (kind === 'walk') this.walkPlayback = move.playback ?? 1;
        if (kind === 'run') this.runPlayback = move.playback ?? 1;
        break;
      }
    }
    const library = await this.animationLibrary('iglesias');
    if (library) {
      const moves = retargetClips(library, model, [FEY_MOVES.sprint, FEY_MOVES.fall],
        ANIMATION_SETS.iglesias.bones, this.straightenBack);
      if (moves) clips.push(...moves);
    }
    for (const moves of await Promise.all(extra)) if (moves) clips.push(...moves);
    return clips.some((c) => c.name === 'walk') ? clips : null;
  }

  /** The libraries of clips monet retargets, loaded once each (null where there's none). */
  private libraries = new Map<string, Promise<SkinnedModel | null>>();
  private animationLibrary(name: keyof typeof ANIMATION_SETS) {
    let lib = this.libraries.get(name);
    if (!lib) {
      const url = ANIMATION_SETS[name].url;
      lib = loadGltf(url).catch(() => null);
      this.libraries.set(name, lib);
    }
    return lib;
  }

  /** How much faster than they were keyed the walk and the run play (see PLAYBACK). */
  walkPlayback = 1;
  runPlayback = 1;

  /** Measure each gait on the same 1.7 m rig used by Soar. */
  private paceTo(keyed: boolean) {
    const { walk, run, sprint } = this.character.pace;
    const { motion } = this.physics;
    this.physics.eyeMetres = HERO_HEIGHT * this.character.eye;
    motion.walkSpeed = keyed && walk ? walk * HERO_HEIGHT * this.walkPlayback : DEFAULT_PACE.walk;
    motion.runSpeed = Math.max(motion.walkSpeed * 1.2, keyed && run ? run * HERO_HEIGHT * this.runPlayback : DEFAULT_PACE.run);
    motion.sprintSpeed = Math.max(motion.runSpeed * 1.05, sprint ? sprint * HERO_HEIGHT : DEFAULT_PACE.sprint);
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
    this.loadChanged();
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

  /**
   * Draw the collision's smooth surface over the picture (for debugging):
   * what faces up green, down blue, the rest grey. Its mesh is made only
   * for this: a collision built without it is built again with it (the one
   * there kept meanwhile).
   */
  get showCollision() {
    return this.collisionShown;
  }
  set showCollision(on: boolean) {
    this.collisionShown = on;
    this.dirty = true;
    const meshed = this.collisionAbort ? this.collisionMeshing : !!this.collisionGrid?.meshed;
    if (on && this.collisionFrom && !meshed) {
      this.collisionFrom = null;
      this.ensureCollision(true);
    } else this.ensureCollision();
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
      this.collisionGrid = this.physics.grid = this.nearGrid = null;
      this.overlay?.set(null);
    }
    this.collisionSince = performance.now();
    this.collisionError = null;
    this.onCollision?.(null);
    this.loadChanged();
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
    // (One voxel size for the whole scene's and the near one, so the floor's
    // found at the same height in both.)
    const voxel = 3 * (splatSize(data.positions, data.scales, use, data.count, core ?? null) ?? 0);
    const up = normalize(this.controls.up);
    this.collisionMeshing = this.collisionShown;
    // A new scene's floor under the camera first, on its own (two builds at
    // once, while the page is busy with the scene, can starve the small one).
    const first = !keep && this.physics.enabled ? this.measureFirst(src, use, { threshold, voxel, up }, abort.signal) : Promise.resolve();
    void first.then(() => {
      if (this.disposed || abort.signal.aborted || this.collisionAbort !== abort) return;
      this.buildAll(src, keep, abort, buildCollision(data, use, { threshold, core, voxel, up, mesh: this.collisionShown, signal: abort.signal }));
    });
  }

  /** The whole scene's collision, once it's built (see ensureCollision). */
  private buildAll(src: object, keep: boolean, abort: AbortController, built: Promise<CollisionGrid>) {
    built.then((grid) => {
      if (this.disposed || this.collisionFrom !== src || this.collisionAbort !== abort) return;
      this.collisionAbort = null;
      this.collisionGrid = this.physics.grid = grid;
      this.nearGrid = null;
      this.overlay?.set(grid);
      // (A rebuild keeps the height the body was measured at, as does the
      // scene's first build the height measured round the camera, so the
      // view doesn't move as it comes in.)
      if (this.physics.enabled && ((!keep && this.measuredIn !== src) || this.physics.eyeHeight === null)) this.physics.measure();
      this.character.reset();
      this.dirty = true;
      this.collisionMs = performance.now() - this.collisionSince;
      this.onCollision?.(grid);
      this.loadChanged();
    }, (e) => {
      if (this.collisionAbort !== abort) return;
      this.collisionAbort = null;
      if ((e as Error).name === 'AbortError') return;
      console.error(e);
      this.collisionError = (e as Error).message;
      // (Built again the next time it's asked for: the scene, physics or a setting changing.)
      this.collisionFrom = null;
      this.loadChanged();
    });
  }

  /**
   * The floor under the camera, found before the whole scene's collision is
   * in: the collision of just the splats in a column round the camera (wide
   * enough for the boom behind her and the body round it) is built, a
   * fraction of the scene, and the body measured on it. So the view's where
   * it'll stay from the first frame of the scene drawn (the boom's length is
   * in eye heights), not moved once the rest comes in. The column's round
   * where the camera is once its load's placed it (see `placed`), and built
   * again wider, or round where the camera's moved to, if that's not inside it.
   */
  private async measureFirst(src: object, use: Uint8Array, opts: { threshold: number; voxel: number; up: Vec3 }, signal: AbortSignal) {
    const { data } = this.cleaned!;
    // (Whoever loaded the scene places the camera once the load's resolved,
    // which may be a frame or more after the splats are in.)
    await this.placed;
    const up = opts.up, p = data.positions;
    const flat = (d: Vec3) => {
      const a = d[0] * up[0] + d[1] * up[1] + d[2] * up[2];
      return Math.hypot(d[0] - up[0] * a, d[1] - up[1] * a, d[2] - up[2] * a);
    };
    // A tenth of the scene across to start with.
    let reach = 0.1 * (this.stats?.coreRadius ?? this.controls.bounds?.radius ?? 10);
    try {
      for (let tries = 0; tries < 4; tries++) {
        if (signal.aborted || this.collisionFrom !== src || this.collisionGrid) return;
        const at = this.controls.eye();
        const near = new Uint8Array(data.count);
        for (let i = 0; i < data.count; i++) {
          if (use[i] && flat([p[i * 3] - at[0], p[i * 3 + 1] - at[1], p[i * 3 + 2] - at[2]]) <= reach) near[i] = 1;
        }
        const grid = await buildCollision(data, near, { ...opts, signal });
        if (this.disposed || signal.aborted || this.collisionFrom !== src || this.collisionGrid) return;
        this.physics.grid = grid;
        const h = this.physics.measure();
        this.physics.grid = null;
        this.nearGrid = grid;
        if (h === null) break;
        this.measuredIn = src;
        // (From where the camera is now to past the end of the boom.)
        const e = this.controls.eye();
        const need = flat([e[0] - at[0], e[1] - at[1], e[2] - at[2]]) + (this.boom + 0.5) * h + 3 * this.physics.radius(grid);
        if (need <= reach) break;
        reach = need * 1.25;
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      console.warn('monet: couldn\'t find the floor ahead of the collision:', e);
    }
    this.floorFrom = src;
    // (The boom as it'll be from the first frame shown, not eased out from
    // where the frames held back had it.)
    this.boomShown = null;
    this.boomClearSince = null;
    this.boomVel = 0;
    this.pivotShown = null;
    this.character.reset();
    this.dirty = true;
    this.loadChanged();
  }

  protected contextRestored() {
    this.sides = null;
    this.setupOverlay();
    this.overlay?.set(this.collisionGrid);
  }

  dispose() {
    this.collisionAbort?.abort();
    this.voxels.dispose();
    this.gpuSides?.dispose();
    this.overlay?.dispose();
    this.sides?.dispose();
    super.dispose();
  }
}

/** a × b, 4 × 4 column-major. */
function multiply(a: ArrayLike<number>, b: ArrayLike<number>): Float32Array {
  const m = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let v = 0;
    for (let k = 0; k < 4; k++) v += a[k * 4 + r] * b[c * 4 + k];
    m[c * 4 + r] = v;
  }
  return m;
}
