import { cross, lookAt, normalize, perspective, type Vec3 } from './math';

export interface OrbitState {
  target: Vec3;
  distance: number;
  /** Radians around the up axis. */
  yaw: number;
  /** Radians above the horizon. */
  pitch: number;
}

/** Orbit / pan / zoom camera driven by pointer, wheel and pinch. */
export class OrbitControls {
  target: Vec3 = [0, 0, 0];
  distance = 5;
  yaw = 0;
  pitch = 0.2;
  up: Vec3 = [0, 1, 0];
  fov = (50 * Math.PI) / 180;
  near = 0.01;
  far = 1000;
  /** Radians per second; 0 disables. */
  autoRotate = 0;
  rotateSpeed = 0.006;
  enabled = true;
  onChange: () => void = () => {};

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
    el.addEventListener('wheel', this.onWheel, { ...o, passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault(), o);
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
    const { x, y, z } = this.frame();
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const d = this.distance;
    return [
      this.target[0] + d * (cp * (sy * x[0] + cy * z[0]) + sp * y[0]),
      this.target[1] + d * (cp * (sy * x[1] + cy * z[1]) + sp * y[1]),
      this.target[2] + d * (cp * (sy * x[2] + cy * z[2]) + sp * y[2]),
    ];
  }

  view(): Float32Array {
    return lookAt(this.eye(), this.target, normalize(this.up));
  }

  projection(aspect: number): Float32Array {
    return perspective(this.fov, aspect, this.near, this.far);
  }

  get state(): OrbitState {
    return { target: [...this.target] as Vec3, distance: this.distance, yaw: this.yaw, pitch: this.pitch };
  }

  set(s: Partial<OrbitState>) {
    if (s.target) this.target = [...s.target] as Vec3;
    if (s.distance !== undefined) this.distance = s.distance;
    if (s.yaw !== undefined) this.yaw = s.yaw;
    if (s.pitch !== undefined) this.pitch = clampPitch(s.pitch);
    this.updateClip();
    this.onChange();
  }

  /** Advance auto-rotation; returns true if the camera moved. */
  update(dt: number): boolean {
    if (!this.autoRotate || this.pointers.size) return false;
    this.yaw += this.autoRotate * dt;
    return true;
  }

  private updateClip() {
    this.near = Math.max(this.distance * 0.002, 1e-4);
    this.far = this.distance * 200;
  }

  private pan(dx: number, dy: number) {
    const v = this.view();
    const right: Vec3 = [v[0], v[4], v[8]];
    const upv: Vec3 = [v[1], v[5], v[9]];
    const k = (2 * this.distance * Math.tan(this.fov / 2)) / this.el.clientHeight;
    for (let i = 0; i < 3; i++) this.target[i] += (-dx * right[i] + dy * upv[i]) * k;
  }

  private zoom(factor: number) {
    this.distance = Math.min(Math.max(this.distance * factor, 1e-3), 1e5);
    this.updateClip();
  }

  private onDown = (e: PointerEvent) => {
    if (!this.enabled) return;
    this.el.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.panMode = e.button === 2 || e.button === 1 || e.shiftKey || e.ctrlKey || e.metaKey;
    if (this.pointers.size === 2) this.pinchDist = this.pinch();
  };

  private onMove = (e: PointerEvent) => {
    const prev = this.pointers.get(e.pointerId);
    if (!prev || !this.enabled) return;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    if (this.pointers.size === 2) {
      prev.x = e.clientX;
      prev.y = e.clientY;
      const d = this.pinch();
      if (this.pinchDist > 0 && d > 0) this.zoom(this.pinchDist / d);
      this.pinchDist = d;
      this.pan(dx / 2, dy / 2);
    } else {
      prev.x = e.clientX;
      prev.y = e.clientY;
      if (this.panMode) this.pan(dx, dy);
      else {
        // Dragging right should spin the scene right regardless of up axis handedness.
        this.yaw -= dx * this.rotateSpeed;
        this.pitch = clampPitch(this.pitch + dy * this.rotateSpeed);
      }
    }
    this.onChange();
  };

  private onUp = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    this.pinchDist = 0;
  };

  private onWheel = (e: WheelEvent) => {
    if (!this.enabled) return;
    e.preventDefault();
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.zoom(Math.exp(delta * 0.0015));
    this.onChange();
  };

  private pinch() {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  dispose() {
    this.abort.abort();
  }
}

function clampPitch(p: number) {
  const lim = Math.PI / 2 - 0.01;
  return Math.min(Math.max(p, -lim), lim);
}

