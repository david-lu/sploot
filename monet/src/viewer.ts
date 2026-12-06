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
import { SplootViewer, lookAt, normalize, type CastShadowBlend, type ViewerOptions, type Vec3 } from 'sploot';
import { buildCollision, defaultCollision, type CollisionGrid, type CollisionSettings } from './collision';
import { Physics } from './physics';
import { Character } from './character';
import { hikerClips } from './humanoid';
import { ANIMATION_SETS, retargetClips, type ClipPick } from './retarget';
import type { Clip, SkinnedModel } from './rig';
import { loadGltf } from './gltf';
import { VoxelOverlay } from './voxels';

export type CameraView = 'first' | 'third';
/** What a retargeted character does that's picked from MonetViewer.MOVES. */
export type MoveKind = 'idle' | 'walk' | 'run' | 'jump';
/** One of MonetViewer.MOVES: a library's clips (as ClipPicks), and how much faster than keyed it plays (a walk or a run). */
export interface Move { set: keyof typeof ANIMATION_SETS; picks: ClipPick[]; playback?: number; label: string; title: string }

/**
 * The character's pseudo-cast shadow (see MonetViewer.shadow): the scene's
 * splats round its feet tinted, sizes in its heights.
 */
export interface ShadowStyle {
  on: boolean;
  /** Its colour, '#rrggbb'. */
  color: string;
  blend: CastShadowBlend;
  /** How strong it is under the feet, and at its edge (0-1). */
  strength: number;
  edgeStrength: number;
  /** How far round the feet it reaches, in the character's heights. */
  radius: number;
  /** How far past the radius its edge fades out, a share of the radius (0: a hard edge). */
  softness: number;
  /** How far below the feet it reaches (down a slope, a step), in the character's heights. */
  depth: number;
  /** How far its edge wobbles in and out, a share of the radius (0: a circle), in how many lumps round it, and whether they boil with the strokes. */
  wobble: number;
  waves: number;
  boil: boolean;
}

export const defaultShadow: ShadowStyle = {
  on: true, color: '#3e3a5c', blend: 'multiply', strength: 0.75, edgeStrength: 0.3, radius: 0.22, softness: 0.6, depth: 0.35,
  wobble: 0.2, waves: 6, boil: true,
};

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
  /** The character's pseudo-cast shadow on the splats round its feet (third person). */
  shadow: ShadowStyle = { ...defaultShadow };

  private viewMode: CameraView;
  private collisionGrid: CollisionGrid | null = null;
  /** The cleaned splats the collision is (being) built from. */
  private collisionFrom: object | null = null;
  /** Stops the build in progress (when another replaces it). */
  private collisionAbort: AbortController | null = null;
  private collisionSettingsValue: CollisionSettings = { ...defaultCollision };
  private collisionShown = false;
  private overlay: VoxelOverlay;
  /** The view the last frame was drawn from. */
  private lastView: Float32Array | null = null;
  /** The character's CPU time in the frames of the last second (its animation and bones): when, and ms. */
  private characterTimes: { at: number; ms: number }[] = [];

  constructor(opts: MonetOptions = {}) {
    // Sorted on the GPU, in the frame: the order is always the frame's own,
    // so turning fast never puts strokes from behind the character over it
    // (the worker's order comes a sort later).
    super({ sort: 'gpu', ...opts });
    this.viewMode = opts.view ?? 'third';
    this.physics = new Physics(this.controls);
    // A walk the legs can keep up with (sploot's was nearer a jog), and a run.
    this.physics.walkSpeed = 1.2;
    this.physics.runFactor = 2.6;
    this.controls.collide = (from, to) => this.physics.resolve(from, to);
    this.overlay = new VoxelOverlay(this.renderer.gl);
    this.character.layer.visible = this.viewMode === 'third';
    this.addLayer(this.character.layer);
    this.setZoom();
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
    this.character.layer.visible = v === 'third';
    this.setZoom();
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
    const t0 = performance.now();
    const moved = this.character.update(dt, {
      feet: [eye[0] - up[0] * h, eye[1] - up[1] * h, eye[2] - up[2] * h],
      up,
      height: h / this.character.eye,
      walkSpeed: run,
      runSpeed: run * this.physics.runFactor,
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
    const H = h / this.character.eye, m = h - H / 2;
    const mid: Vec3 = [eye[0] - up[0] * m, eye[1] - up[1] * m, eye[2] - up[2] * m];
    this.seeThrough = this.viewMode === 'third' ? { to: mid, radius: H * 0.6, stop: H * 0.55, opacity: this.seeThroughOpacity } : null;
    this.castShadow = this.viewMode === 'third' && this.characterLoaded ? this.shadowUnder(eye, up, h, H) : null;
    void now;
  }

  /**
   * The pseudo-cast shadow for this frame: on the floor under the feet,
   * fainter and wider the higher they are over it (null: off).
   */
  private shadowUnder(eye: Vec3, up: Vec3, h: number, H: number) {
    const sh = this.shadow;
    if (!sh.on || !(sh.radius > 0)) return null;
    // On physics' floor under the eyes (the feet where there's none), so it
    // stays on the ground in a jump and as the landing dips the feet below it.
    const floor = this.physics.active ? this.physics.floorBelow(eye, h + H * 2) : null;
    const d = floor ?? h;
    const lift = Math.max(d - h, 0);  // how high the feet are over it
    const fade = 1 / (1 + 1.5 * lift / H);
    const hex = parseInt(sh.color.slice(1), 16) || 0;
    return {
      at: [eye[0] - up[0] * d, eye[1] - up[1] * d, eye[2] - up[2] * d] as Vec3,
      up,
      radius: sh.radius * H * (1 + 0.5 * lift / H),
      color: [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255] as Vec3,
      blend: sh.blend,
      strength: sh.strength * fade,
      edgeStrength: sh.edgeStrength * fade,
      softness: sh.softness,
      below: Math.max(sh.depth, 0.01) * H,
      above: 0.12 * H,
      wobble: { amount: sh.wobble, waves: sh.waves, boil: sh.boil },
    };
  }

  /** The character's CPU time per frame (its animation and bones), ms, averaged over the last second; null before a frame. */
  get characterMs(): number | null {
    const t = this.characterTimes;
    return t.length ? t.reduce((a, s) => a + s.ms, 0) / t.length : null;
  }

  protected viewMatrix(): Float32Array {
    return (this.lastView = this.viewMode === 'third' ? this.thirdPerson() : this.controls.view());
  }

  /** The third-person view: from the boom behind the eyes, looking the way the controls look. */
  private thirdPerson(): Float32Array {
    const c = this.controls, v = c.view();
    const up = normalize(c.up), h = this.eyeHeight;
    const eye = c.eye();
    const fwd: Vec3 = [-v[2], -v[6], -v[10]];
    const lift = this.boomRise * h;
    const pivot: Vec3 = [eye[0] + up[0] * lift, eye[1] + up[1] * lift, eye[2] + up[2] * lift];
    const b = this.boom * h;
    const at: Vec3 = [pivot[0] - fwd[0] * b, pivot[1] - fwd[1] * b, pivot[2] - fwd[2] * b];
    // Tipped down a touch, the head about level with it (the figure in the picture's lower half).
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
    this.ensureCollision();
  }

  /**
   * Swap the character for a rigged glTF model (.glb or .gltf): its clips
   * are found by name (idle, walk, run, jump), and it's sized to the body.
   * One with no clips, rigged to monet's skeleton (its joint names),
   * gets hand-keyed ones, retargeted onto it (see retarget.ts): an idle,
   * walk, run and jump picked from MOVES (`setMove`): Unity-chan's, Kevin
   * Iglesias's (both where they've been baked into public/animations; they
   * aren't in the repository) or Quaternius's. If none can be had, monet's
   * own, fitted to it (see hikerClips). A model animated
   * by hand walks and runs at the pace its clips were keyed at.
   */
  async loadCharacter(url: string) {
    // (Only the latest asked for is put on: one switched to quickly isn't overtaken by one still loading.)
    const asked = ++this.characterAsked;
    const model = await loadGltf(url);
    if (this.disposed || asked !== this.characterAsked) return;
    let keyed = model.clips.length > 0;
    this.retargeted = null;
    this.walkPlayback = 1;
    if (!keyed) {
      const clips = await this.keyedClips(model);
      if (this.disposed || asked !== this.characterAsked) return;
      if (clips?.length) { model.clips = clips; keyed = true; this.retargeted = model; }
      else model.clips = hikerClips(model) ?? [];
    }
    this.character.setModel(model);
    this.characterLoaded = true;
    this.paceTo(keyed);
    this.layerChanged();
  }

  /**
   * The hand-keyed moves to choose from, for each of standing, walking,
   * running and jumping: which library, which of its clips (as retargeted,
   * see ClipPick), and how much faster than keyed a walk or run plays
   * (Unity-chan's as her own sample plays them, 1.5 times: her walk is
   * keyed at a step and a half a second; Quaternius's easy stroll, the
   * same, a little faster, to a walk's usual 1.8). The defaults are in
   * `moves`; where one's library isn't there, the first of its kind whose
   * library is.
   */
  static readonly MOVES: Record<MoveKind, Record<string, Move>> = {
    idle: {
      'unitychan-0': { set: 'unitychan', picks: [{ name: 'idle', from: 'WAIT00' }], label: 'Unity-chan', title: 'Unity-chan\'s idle: standing easy, swaying a little' },
      'unitychan-1': { set: 'unitychan', picks: [{ name: 'idle', from: 'WAIT01' }], label: 'Unity-chan 2', title: 'Unity-chan\'s WAIT01 (played as a loop)' },
      'unitychan-2': { set: 'unitychan', picks: [{ name: 'idle', from: 'WAIT02' }], label: 'Unity-chan 3', title: 'Unity-chan\'s WAIT02 (played as a loop)' },
      'unitychan-3': { set: 'unitychan', picks: [{ name: 'idle', from: 'WAIT03' }], label: 'Unity-chan 4', title: 'Unity-chan\'s WAIT03 (played as a loop)' },
      'unitychan-4': { set: 'unitychan', picks: [{ name: 'idle', from: 'WAIT04' }], label: 'Unity-chan 5', title: 'Unity-chan\'s WAIT04 (played as a loop)' },
      'iglesias-1': { set: 'iglesias', picks: [{ name: 'idle', from: 'Idle01', straighten: 0.7, thumbs: 0.4 }], label: 'Iglesias', title: 'Kevin Iglesias\'s Idle01, its soft knees straightened a little and its thumbs brought in' },
      'iglesias-2': { set: 'iglesias', picks: [{ name: 'idle', from: 'Idle02', straighten: 0.7 }], label: 'Iglesias 2', title: 'Kevin Iglesias\'s Idle02, its soft knees straightened a little' },
      ual: { set: 'ual', picks: [{ name: 'idle', from: 'Idle_Loop' }], label: 'Quaternius', title: 'Quaternius\'s idle' },
    },
    walk: {
      unitychan: { set: 'unitychan', picks: [{ name: 'walk', from: 'WALK00_F', gait: true }], playback: 1.5, label: 'Unity-chan', title: 'Unity-chan\'s light, girlish walk' },
      iglesias: { set: 'iglesias', picks: [{ name: 'walk', from: 'Walk01', gait: true, arms: 0.45, torso: 0.45 }], label: 'Iglesias', title: 'Kevin Iglesias\'s feminine walk, its shoulders turning and arms swinging 55% less' },
      ual: { set: 'ual', picks: [{ name: 'walk', from: 'Walk_Loop', gait: true }], playback: 1.2, label: 'Quaternius', title: 'Quaternius\'s easy stroll' },
    },
    run: {
      unitychan: { set: 'unitychan', picks: [{ name: 'run', from: 'RUN00_F', gait: true }], playback: 1.5, label: 'Unity-chan', title: 'Unity-chan\'s light, girlish run' },
      'iglesias-run': { set: 'iglesias', picks: [{ name: 'run', from: 'Run01', gait: true, arms: 0.7 }], label: 'Iglesias run', title: 'Kevin Iglesias\'s easy, even run, its arms swinging 30% less' },
      'iglesias-sprint': { set: 'iglesias', picks: [{ name: 'run', from: 'Sprint01', gait: true }], label: 'Iglesias sprint', title: 'Kevin Iglesias\'s fast, driving sprint' },
      'ual-jog': { set: 'ual', picks: [{ name: 'run', from: 'Jog_Fwd_Loop', gait: true }], label: 'Quaternius jog', title: 'Quaternius\'s upright jog' },
      'ual-sprint': { set: 'ual', picks: [{ name: 'run', from: 'Sprint_Loop', gait: true }], label: 'Quaternius sprint', title: 'Quaternius\'s full sprint' },
    },
    jump: {
      unitychan: { set: 'unitychan', picks: [{ name: 'jump', from: 'JUMP01', once: true }, { name: 'land', from: 'JUMP01', once: true }], label: 'Unity-chan hop', title: 'Unity-chan\'s little hop, arms thrown up, and its landing' },
      'unitychan-big': { set: 'unitychan', picks: [{ name: 'jump', from: 'JUMP00', once: true }, { name: 'land', from: 'JUMP00', once: true }], label: 'Unity-chan jump', title: 'Unity-chan\'s big tucked jump, and its landing' },
      iglesias: { set: 'iglesias', picks: [{ name: 'jump', from: 'Jump01', once: true }, { name: 'land', from: 'Land01', once: true }], label: 'Iglesias', title: 'Kevin Iglesias\'s tuck jump and landing' },
      ual: { set: 'ual', picks: [{ name: 'air', from: 'Jump_Loop' }, { name: 'land', from: 'Jump_Land', lowest: true }], label: 'Quaternius', title: 'Quaternius\'s jump loop and landing crouch' },
    },
  };
  /** The moves picked: by default Iglesias's idle, Iglesias's walk, Quaternius's jog and Unity-chan's hop. */
  private moves: Record<MoveKind, string> = { idle: 'iglesias-1', walk: 'iglesias', run: 'iglesias-run', jump: 'unitychan' };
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
  /** How many characters have been asked for (loadCharacter): only the latest is put on. */
  private characterAsked = 0;
  /** Whether a character's been put on (until then none is drawn, so it casts no shadow). */
  private characterLoaded = false;

  /** How much of the character's resting arch every move straightens out (`retargetClips`' `back`): Ema rests with her spine and chest leaning back. */
  straightenBack = 0.4;

  /**
   * The hand-keyed clips, retargeted onto `model` (null if it isn't rigged
   * to monet's joint names, or there are none to be had): each move as
   * picked, or where its library isn't there (Iglesias's and Unity-chan's
   * aren't in the repository), the first of its kind whose library is.
   */
  private async keyedClips(model: SkinnedModel): Promise<Clip[] | null> {
    const clips: Clip[] = [];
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

  /** Walking and running speeds: the clips' own paces (keyed), or the hiker's. */
  private paceTo(keyed: boolean) {
    const { walk, run } = this.character.pace, eye = this.character.eye;
    if (keyed && walk > 0 && run > walk) {
      // (Paces are figure heights a second; physics' speeds, eye heights.)
      this.physics.walkSpeed = (walk * this.walkPlayback) / eye;
      this.physics.runFactor = Math.max((run * this.runPlayback) / (walk * this.walkPlayback), 1.2);
    } else {
      this.physics.walkSpeed = 1.2;
      this.physics.runFactor = 2.6;
    }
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
