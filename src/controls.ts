import { cross, lookAt, normalize, perspective, type Vec3 } from './math';

export interface OrbitState {
  target: Vec3;
  distance: number;
  /** Radians around the up axis. */
  yaw: number;
  /** Radians above the horizon. */
  pitch: number;
  /** Radians the camera turns counter-clockwise around its view direction (the picture turns the other way). */
  roll?: number;
}

/** What a drag does: 'look' turns toward it, 'grab' drags the picture along. */
export type DragMode = 'look' | 'grab';

const TURN_SPEED = 0.005;

/**
 * The camera, driven by pointer, wheel, pinch and keys. Drag to look around
 * from where the camera is. WASD or the arrows move, Q and E go down and
 * up, Shift goes faster and C slower. The wheel moves forward. Right-drag
 * (or Ctrl- or Cmd-drag) pans. On a touch screen: one finger looks around, a pinch moves
 * forward and back (as the wheel), two fingers dragged pan.
 * Panning, like the keys, follows the mode.
 * - `'walk'` (default): moving stays level (looking up or down doesn't take
 *   you up or down); Q and E still change your height.
 * - `'fly'`: you move the way you look.
 * The camera looks at `target` from `distance` away; the distance sets how
 * far a move goes and the clipping planes.
 */
export class OrbitControls {
  target: Vec3 = [0, 0, 0];
  distance = 5;
  yaw = 0;
  pitch = 0.2;
  roll = 0;
  up: Vec3 = [0, 1, 0];
  /** Vertical field of view, radians. */
  fov = (50 * Math.PI) / 180;
  near = 0.01;
  far = 1000;
  /**
   * A sphere holding the whole scene. The far plane reaches past it, so
   * far-off splats (a scene's sky) aren't cut away.
   */
  bounds: { center: Vec3; radius: number } | null = null;
  mode: 'fly' | 'walk' = 'walk';
  /** Radians per pixel of mouse look, scaled down for lenses narrower than 50°. */
  rotateSpeed = TURN_SPEED;
  /**
   * What a drag does while the camera stands still: `'look'` (default) turns
   * the camera toward it, like a mouse in a first-person game, so the picture
   * moves against the pointer; `'grab'` drags the picture along with the
   * pointer instead, like Street View (the point under it stays there at the
   * default `rotateSpeed`).
   */
  drag: DragMode = 'look';
  /** What a drag does while keys move the camera: as `drag` (default `'look'`). */
  dragMoving: DragMode = 'look';
  /** Rotate around the target on drag, keeping first-person mouse look independent. */
  orbit = false;
  /** Fly speed, in units of the orbit distance per second. */
  moveSpeed = 0.6;
  /**
   * Multiplies every move: keys, scroll and panning (default 1). Moves are
   * measured in the orbit distance, so a scene that starts with its target
   * just in front of the camera moves slowly; turn this up for it.
   */
  speed = 1;
  /**
   * Whether the pointer, wheel and keys move the camera. Turning it off
   * also lets go of the keys held (a key down then would keep moving it).
   */
  get enabled() {
    return this.enabledValue;
  }
  set enabled(on: boolean) {
    this.enabledValue = on;
    if (!on) this.releaseInput();
  }
  private enabledValue = true;
  /**
   * Where a move of the eye from `from` toward `to` may go (a game sets it to
   * its physics: see monet/src/physics.ts); null moves freely. Turning, and
   * setting the camera with `set` or `setEye`, aren't moves.
   */
  collide: ((from: Vec3, to: Vec3) => Vec3) | null = null;
  /**
   * What the wheel, a trackpad's pinch or scroll and a touch pinch do
   * instead of moving forward and back (a game's camera distance): called
   * with how far in (positive) or out, about 1 for doubling the spread of
   * the fingers; null moves.
   */
  zoom: ((by: number) => void) | null = null;
  /** KeyboardEvent code toggling mouse look, or null to let the host handle it. */
  firstPersonKey: string | null = 'Tab';
  onChange: () => void = () => {};
  private keys = new Set<string>();
  private flyRaf = 0;
  private flyLast = 0;
  private velocity: Vec3 = [0, 0, 0];

  private el: HTMLElement;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;
  private panMode = false;
  private abort = new AbortController();

  constructor(el: HTMLElement) {
    this.el = el;
    el.style.touchAction = 'none';
    const o = { signal: this.abort.signal };
    el.addEventListener('pointerdown', this.onDown, o);
    el.addEventListener('pointermove', this.onMove, o);
    el.addEventListener('pointerup', this.onUp, o);
    el.addEventListener('pointercancel', this.onUp, o);
    // The drag was taken away (the window lost focus, say) without a pointerup.
    el.addEventListener('lostpointercapture', this.onUp, o);
    el.addEventListener('wheel', this.onWheel, { ...o, passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault(), o);
    window.addEventListener('keydown', this.onKey, o);
    window.addEventListener('keyup', this.onKey, { ...o, capture: true });
    window.addEventListener('blur', this.releaseInput, o);
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.releaseInput(); }, o);
    document.addEventListener('pointerlockchange', this.onLockChange, o);
    document.addEventListener('pointerlockerror', this.lockFailed, o);
    el.addEventListener('pointerleave', () => { this.lastMouse = null; }, o);
  }

  private releaseInput = () => {
    this.keys.clear();
    this.jumpAt = -Infinity;
    this.pointers.clear();
    this.velocity.fill(0);
    cancelAnimationFrame(this.flyRaf);
    this.flyRaf = 0;
    this.firstPerson = false;
  };

  /** Unit vector from the target to the eye. */
  private back(yaw = this.yaw, pitch = this.pitch): Vec3 {
    const { x, y, z } = this.frame();
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    return [0, 1, 2].map((i) => cp * (sy * x[i] + cy * z[i]) + sp * y[i]) as Vec3;
  }

  /** Orthonormal frame: x and z span the horizon, y is up. */
  private frame(): { x: Vec3; y: Vec3; z: Vec3 } {
    const y = normalize(this.up);
    const ref: Vec3 = Math.abs(y[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const x = normalize(cross(y, ref));
    const z = cross(x, y);
    return { x, y, z };
  }

  eye(): Vec3 {
    const b = this.back();
    const d = this.distance;
    return [this.target[0] + d * b[0], this.target[1] + d * b[1], this.target[2] + d * b[2]];
  }

  view(): Float32Array {
    const m = lookAt(this.eye(), this.target, normalize(this.up));
    if (!this.roll) return m;
    // Roll: turn the camera's x and y axes (the rows of the view matrix).
    const c = Math.cos(this.roll), s = Math.sin(this.roll);
    for (let col = 0; col < 4; col++) {
      const x = m[col * 4], y = m[col * 4 + 1];
      m[col * 4] = c * x + s * y;
      m[col * 4 + 1] = -s * x + c * y;
    }
    return m;
  }

  /** Move the camera to `eye`, keeping where it looks. */
  setEye(eye: Vec3) {
    const b = this.back();
    this.target = [eye[0] - this.distance * b[0], eye[1] - this.distance * b[1], eye[2] - this.distance * b[2]];
    this.onChange();
  }

  /** Turn the camera where it stands (radians). */
  turn(yaw: number, pitch: number, roll = this.roll) {
    const eye = this.eye();
    this.yaw = yaw;
    this.pitch = clampPitch(pitch);
    this.roll = roll;
    this.setEye(eye);
  }

  projection(aspect: number): Float32Array {
    let far = this.far;
    if (this.bounds) {
      const e = this.eye(), c = this.bounds.center;
      far = Math.max(far, (Math.hypot(e[0] - c[0], e[1] - c[1], e[2] - c[2]) + this.bounds.radius) * 1.01);
    }
    return perspective(this.fov, aspect, this.near, far);
  }

  get state(): OrbitState {
    return { target: [...this.target] as Vec3, distance: this.distance, yaw: this.yaw, pitch: this.pitch, roll: this.roll };
  }

  /** Set any of the orbit state, and the field of view (radians). */
  set(s: Partial<OrbitState> & { fov?: number }) {
    if (s.target || s.distance !== undefined) this.velocity.fill(0);
    if (s.target) this.target = [...s.target] as Vec3;
    if (s.distance !== undefined) this.distance = s.distance;
    if (s.yaw !== undefined) this.yaw = s.yaw;
    if (s.pitch !== undefined) this.pitch = clampPitch(s.pitch);
    if (s.roll !== undefined) this.roll = s.roll;
    if (s.fov !== undefined) this.fov = Math.min(Math.max(s.fov, 0.01), 3);
    this.updateClip();
    this.onChange();
  }

  private updateClip() {
    this.near = Math.max(this.distance * 0.002, 1e-4);
    this.far = this.distance * 200;
  }

  /** Slide by a drag of (dx, dy) px: across the screen flying; walking, level sideways and straight up. */
  private pan(dx: number, dy: number) {
    const k = (2 * this.distance * Math.tan(this.fov / 2) * this.speed) / Math.max(this.el.clientHeight, 1);
    this.move([-dx * k, dy * k, 0]);
  }

  private onDown = (e: PointerEvent) => {
    // A stray third contact must not turn a pinch into a look gesture.
    if (!this.enabled || this.pointers.size >= 2 || (this.firstPerson && e.pointerType === 'mouse')) return;
    this.el.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // Not Shift: it's the key for moving faster, and panning moves the picture
    // the other way from looking, so a drag while moving fast would turn round.
    this.panMode = e.button === 2 || e.button === 1 || e.ctrlKey || e.metaKey;
    if (this.pointers.size === 2) this.pinchDist = this.pinch();
  };

  private onMove = (e: PointerEvent) => {
    if (!this.enabled) return;
    if (this.firstPerson && e.pointerType === 'mouse') {
      if (this.fp === 'locked') {
        if (e.movementX || e.movementY) this.look(e.movementX, e.movementY);
      } else if (this.fp === 'unlocked') {
        // Start at the first position inside the canvas, never at the
        // fullscreen button or the previous window's cursor position.
        const last = this.lastMouse;
        this.lastMouse = { x: e.clientX, y: e.clientY };
        if (last) this.look(e.clientX - last.x, e.clientY - last.y);
      }
      return;
    }
    const prev = this.pointers.get(e.pointerId);
    if (!prev) return;
    // A mouse with no button held has let go, whether or not its pointerup came.
    if (e.pointerType === 'mouse' && e.buttons === 0) return this.onUp(e);
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    if (this.pointers.size === 2) {
      prev.x = e.clientX;
      prev.y = e.clientY;
      // Spreading the fingers moves forward (doubling their spread, about
      // three-quarters of the distance to the target), pinching moves back.
      const d = this.pinch();
      if (this.pinchDist > 0 && d > 0) {
        const by = Math.log(d / this.pinchDist);
        if (this.zoom) this.zoom(by);
        else this.move([0, 0, by * this.distance * this.speed]);
      }
      this.pinchDist = d;
      this.pan(dx / 2, dy / 2);
    } else {
      prev.x = e.clientX;
      prev.y = e.clientY;
      if (this.panMode) this.pan(dx, dy);
      else return this.look(dx, dy);
    }
    this.onChange();
  };

  /**
   * Look around from where the camera stands, for a drag of (dx, dy) px.
   * Grabbing turns the other way, by the angle a pixel spans at the middle
   * of the picture.
   */
  private look(dx: number, dy: number) {
    if (this.orbit && !this.firstPerson) {
      this.set({ yaw: this.yaw - dx * this.rotateSpeed, pitch: this.pitch + dy * this.rotateSpeed });
      return;
    }
    const grab = !this.firstPerson && (this.keyDir().some(Boolean) ? this.dragMoving : this.drag) === 'grab';
    const k = grab
      ? -(this.rotateSpeed / TURN_SPEED) * 2 * Math.tan(this.fov / 2) / Math.max(this.el.clientHeight, 1)
      : this.rotateSpeed * Math.min(1, this.fov / (50 * Math.PI / 180));
    this.turn(this.yaw - dx * k, this.pitch + dy * k);
  }

  /**
   * First person: the pointer is locked to the picture and hidden, and
   * moving the mouse looks around as dragging does, with no button held.
   * `firstPersonKey` (Tab by default) toggles it. Escape leaves too.
   * If the browser declines capture, look within the bounds of the canvas.
   */
  get firstPerson() {
    return this.fp !== 'off';
  }
  set firstPerson(on: boolean) {
    if (on === this.firstPerson) return;
    this.lastMouse = null;
    if (!on) {
      this.fp = 'off';
      if (document.pointerLockElement === this.el) document.exitPointerLock();
      this.onFirstPerson?.(false);
      return;
    }
    this.pointers.clear();
    this.fp = 'pending';
    this.onFirstPerson?.(true);
    try {
      this.el.requestPointerLock()?.catch(this.lockFailed);
    } catch { this.lockFailed(); }
  }
  /** Called when first person starts or ends. */
  onFirstPerson?: (on: boolean) => void;
  private fp: 'off' | 'pending' | 'locked' | 'unlocked' = 'off';
  private lastMouse: { x: number; y: number } | null = null;
  private lockFailed = () => {
    // Only an initial denial gets the fallback. Escape or blur must always
    // release mouse look, even if fullscreen is still active.
    if (this.fp === 'pending') this.fp = 'unlocked';
  };
  private onLockChange = () => {
    if (document.pointerLockElement === this.el) {
      if (this.fp !== 'off') this.fp = 'locked';
      else document.exitPointerLock();
    } else if (this.fp === 'locked') {
      // Left by the browser (Escape, or the window losing focus).
      this.firstPerson = false;
    }
  };

  private onUp = (e: PointerEvent) => {
    if (this.pointers.delete(e.pointerId)) this.pinchDist = 0;
  };

  private onWheel = (e: WheelEvent) => {
    if (!this.enabled) return;
    e.preventDefault();
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.el.clientHeight : 1);
    if (this.zoom) {
      // (A trackpad's pinch comes as the wheel with Ctrl held, in smaller steps.)
      this.zoom(Math.max(Math.min(-delta * (e.ctrlKey ? 0.01 : 0.001), 0.5), -0.5));
      this.onChange();
      return;
    }
    this.move([0, 0, Math.max(Math.min(-delta * 0.002, 0.5), -0.5) * this.distance * this.speed]);
    this.onChange();
  };

  /**
   * Move eye and target together: right, up and forward on screen; walking,
   * right and forward along the ground and up along the up axis.
   */
  private move([r, u, f]: Vec3) {
    const v = this.view();
    let right: Vec3 = [v[0], v[4], v[8]];
    let upv: Vec3 = [v[1], v[5], v[9]];
    let fwd: Vec3 = [-v[2], -v[6], -v[10]];
    if (this.mode === 'walk') {
      const { y } = this.frame();
      // Level: the direction you face, flattened onto the ground.
      const b = this.back(this.yaw, 0);
      fwd = [-b[0], -b[1], -b[2]];
      right = cross(fwd, y);
      upv = y;
    }
    this.translate([0, 1, 2].map((i) => r * right[i] + u * upv[i] + f * fwd[i]) as Vec3);
  }

  private translate(d: Vec3) {
    if (this.collide) {
      const e = this.eye();
      const got = this.collide(e, [e[0] + d[0], e[1] + d[1], e[2] + d[2]]);
      d = [got[0] - e[0], got[1] - e[1], got[2] - e[2]];
    }
    for (let i = 0; i < 3; i++) this.target[i] += d[i];
  }

  private static FLY_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyC', 'ShiftLeft', 'ShiftRight',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
  private onKey = (e: KeyboardEvent) => {
    if (e.type === 'keyup') {
      // Account for time spent with the old keys down. A short tap can
      // otherwise start and end between two frames without moving at all.
      if (this.flyRaf && this.keys.has(e.code)) this.advanceFlight(performance.now());
      this.keys.delete(e.code);
      return;
    }
    if (e.code === 'Escape' && this.firstPerson) {
      this.firstPerson = false;
      return;
    }
    if (!this.enabled || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest?.('input, select, textarea, [contenteditable]')) return;
    // First person in and out. Only from the picture (nothing else has the
    // focus): Tab still moves through the page's controls.
    if (this.firstPersonKey && e.code === this.firstPersonKey && !e.shiftKey && !e.repeat) {
      if (this.firstPerson || t === document.body || t === document.documentElement || t === this.el) {
        e.preventDefault();
        this.firstPerson = !this.firstPerson;
      }
      return;
    }
    // Space: a jump, for physics to take (see takeJump). Only from the
    // picture, like Tab: on a focused button it presses the button.
    if (e.code === 'Space') {
      if (this.firstPerson || t === document.body || t === document.documentElement || t === this.el) {
        e.preventDefault();
        if (!e.repeat) this.jumpAt = performance.now();
      }
      return;
    }
    if (!OrbitControls.FLY_KEYS.has(e.code)) return;
    if (e.code.startsWith('Arrow')) e.preventDefault();  // not scroll the page
    if (this.keys.has(e.code)) return;
    if (this.flyRaf) this.advanceFlight(performance.now());
    this.keys.add(e.code);
    if (!this.flyRaf) {
      this.flyLast = performance.now();
      this.flyRaf = requestAnimationFrame(this.fly);
    }
  };
  /** Match Soar's camera-relative movement on both sets of keys. */
  private keyDir(): Vec3 {
    const k = this.keys;
    return [
      (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0),
      (k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0),
      (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0),
    ];
  }
  /**
   * The keys held: `move` right, up and forward (each -1, 0 or 1), and
   * whether Shift (faster) is. For physics, which moves the camera itself
   * while `driven` is set.
   */
  input() {
    const k = this.keys;
    return { move: this.keyDir(), fast: k.has('ShiftLeft') || k.has('ShiftRight') };
  }

  /** When Space was last pressed (performance.now), once: then null until it's pressed again. For jumping. */
  takeJump(): number | null {
    const at = this.jumpAt;
    this.jumpAt = -Infinity;
    return at === -Infinity ? null : at;
  }
  private jumpAt = -Infinity;

  /** Set while Monet's physics reads `input` and moves the camera itself. */
  driven = false;

  /** The camera's level right and forward, walking (unit vectors). */
  levelAxes(): { right: Vec3; forward: Vec3 } {
    const { y } = this.frame();
    const b = this.back(this.yaw, 0);
    const forward: Vec3 = [-b[0], -b[1], -b[2]];
    return { right: cross(forward, y), forward };
  }

  private fly = (now: number) => {
    this.flyRaf = 0;
    if (this.advanceFlight(now)) this.flyRaf = requestAnimationFrame(this.fly);
  };

  private advanceFlight(now: number) {
    const { move: [r, u, f], fast } = this.input();
    // The frame timestamp can precede an input event already handled.
    const dt = Math.min(now - this.flyLast, 250) / 1000;
    this.flyLast = Math.max(now, this.flyLast);
    if (this.driven) this.velocity.fill(0);
    if (!r && !u && !f && !this.velocity.some(Boolean)) return false;
    if (this.driven || dt <= 0) return true;

    // As in Soar's free camera, fly along the sight line, strafe level and
    // rise along scene up. A diagonal should be no faster than one key.
    const { right, forward } = this.levelAxes();
    const up = normalize(this.up), back = this.back();
    const direction = right.map((x, i) => r * x + u * up[i] + f * (this.mode === 'fly' ? -back[i] : forward[i]));
    const base = this.distance * this.moveSpeed * this.speed;
    if (!base) { this.velocity.fill(0); return false; }
    const speed = base * (fast ? 3 : this.keys.has('KeyC') ? 0.2 : 1);
    const scale = speed / (Math.hypot(...direction) || 1);
    // Integrate the exponential response over the frame, including braking.
    const rate = 9, blend = 1 - Math.exp(-rate * dt);
    const delta = direction.map((axis, i) => {
      const want = axis * scale, change = (want - this.velocity[i]) * blend;
      this.velocity[i] += change;
      if (!want && Math.abs(this.velocity[i]) < base * 0.001) this.velocity[i] = 0;
      return want * dt - change / rate;
    }) as Vec3;
    this.translate(delta);
    this.onChange();
    return true;
  }

  private pinch() {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  dispose() {
    this.releaseInput();
    this.abort.abort();
  }
}

function clampPitch(p: number) {
  const lim = Math.PI / 2 - 0.01;
  return Math.min(Math.max(p, -lim), lim);
}

