/**
 * Who's after her, on the screen: detection marks, as shooters and stealth games draw them (Far Cry's, say), round
 * the middle of the picture, on a circle that isn't itself drawn: a mark for each gunner that has her in sight, at
 * its bearing (the top ahead of the camera, the bottom behind it, the sides to the sides), and an arrowhead further
 * out for each missile after her.
 *
 * Drawn by a shader (its own small canvas over the picture), so each mark can be as soft or as hard as the danger
 * it stands for. Soft and slow reads as harmless, sharp and fast as a threat: a gunner that's only just seen her is
 * a faint, wide, blurred smudge of white; as it lines her up the mark draws in, brightens and firms up through
 * yellow and orange; firing, it's a hard, bright red arc, pulsing, with a glow round it. A launcher locking on is
 * orange, with a second arc inside the ring. A missile's arrowhead goes from a soft blur far off to a sharp, bright,
 * fast-blinking point as it closes. Marks fade in and out rather than popping.
 */
import * as THREE from 'three';
import { MISSILE_TRACK_TIME, type Gunner, type Gunners, type Missile } from './npcs';

/** The most marks drawn at once, and how far off (m) a missile's arrowhead starts to show. */
const MAX = 16, MISSILE_SEEN = 400;

const VERT = /* glsl */ `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = /* glsl */ `
precision highp float;
uniform vec2 uCentre;   // (device pixels, from the bottom left)
uniform float uR;       // the ring's radius (device pixels)
uniform float uTime;
uniform int uCount;
// Each mark: its bearing (radians clockwise from the top), its danger (0-1), how much it's showing (0-1), and what
// it is (0: a rifle, 1: a launcher, 2: a missile); and whether it's firing (0-1).
uniform vec4 uMark[${MAX}];
uniform float uFire[${MAX}];

const float PI = 3.14159265;
vec3 dangerColour(float k, float kind, float fire) {
  vec3 white = vec3(1.0), yellow = vec3(1.0, 0.84, 0.29), orange = vec3(1.0, 0.55, 0.12), red = vec3(1.0, 0.2, 0.13);
  vec3 c = kind > 0.5 ? mix(white, orange, smoothstep(0.0, 0.7, k)) : k < 0.5 ? mix(white, yellow, k * 2.0) : mix(yellow, orange, (k - 0.5) * 2.0);
  return mix(c, red, fire);
}
// (How far round from one bearing to another, either way: 0 to pi.)
float apart(float a, float b) { float d = mod(a - b + PI, 2.0 * PI) - PI; return abs(d); }

void main() {
  vec2 p = gl_FragCoord.xy - uCentre;
  float r = length(p) / uR, a = atan(p.x, p.y);
  vec3 col = vec3(0.0);
  float cover = 0.0;
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uCount) break;
    vec4 m = uMark[i];
    float k = m.y, show = m.z, kind = m.w, fire = uFire[i];
    // How hard it is: the danger (and all the way when firing).
    float h = max(k * k, fire);
    float da = apart(a, m.x);
    // How strong: faint when it's little danger, full (and pulsing) as it fires.
    float pulse = 1.0 - 0.3 * fire * (0.5 + 0.5 * sin(uTime * 28.0));
    float strength = show * mix(0.3, 1.0, k) * pulse;
    vec3 c = dangerColour(k, kind, fire);
    if (kind < 1.5) {
      // A gunner: an arc just outside the ring. Soft: wide and blurred all round; hard: tighter and crisp-edged.
      float halfSpan = mix(0.34, 0.2, h), sa = mix(0.22, 0.02, h);
      float rc = 1.09, halfThick = mix(0.045, 0.06, k), sr = mix(0.14, 0.008, h);
      float along = 1.0 - smoothstep(halfSpan - sa, halfSpan + sa, da);
      float across = 1.0 - smoothstep(halfThick - sr, halfThick + sr, abs(r - rc));
      float core = along * across * strength;
      // And a glow round it (round a firing one, red and wider).
      float glowW = mix(0.16, 0.07, h) + 0.05 * fire;
      float glow = (1.0 - smoothstep(0.0, halfSpan + 0.3, da)) * exp(-pow((r - rc) / glowW, 2.0)) * strength * mix(0.35, 0.55, fire);
      col += c * (core + glow * 0.6);
      cover = max(cover, max(core, glow * 0.6));
      if (kind > 0.5) {
        // (A launcher's second arc, inside the ring.)
        float in2 = (1.0 - smoothstep(halfSpan * 0.6 - sa, halfSpan * 0.6 + sa, da)) * (1.0 - smoothstep(0.012 - sr * 0.5, 0.012 + sr * 0.5, abs(r - 0.93))) * strength * 0.85;
        col += c * in2; cover = max(cover, in2);
      }
    } else {
      // A missile: an arrowhead outside the ring pointing out at it; sharper, brighter and blinking faster the
      // nearer it is (its danger).
      float blink = mix(1.0, step(-0.3, sin(uTime * (6.0 + 30.0 * k))), smoothstep(0.1, 0.4, k));
      float size = mix(0.1, 0.17, k), base = 1.3;
      // (Its frame: u out from the middle, v across, in ring radii, from the arrowhead's back.)
      float u = r * cos(da) - base, v = r * sin(da);
      // (Inside: between its two sides closing to the tip, and past the notch cut in its back.)
      float sdf = max(max(abs(v) - (size - u) * 0.75, u - size), abs(v) * 0.9 - u - 0.04);
      float soft = mix(0.05, 0.006, h);
      float tri = (1.0 - smoothstep(-soft, soft, sdf)) * show * mix(0.45, 1.0, k) * blink;
      vec3 mc = mix(vec3(1.0, 0.45, 0.25), vec3(1.0, 0.16, 0.1), k);
      float glow = exp(-pow(max(sdf, 0.0) / mix(0.08, 0.03, h), 2.0)) * show * blink * 0.4;
      col += mc * (tri + glow * 0.5);
      cover = max(cover, max(tri, glow * 0.5));
    }
  }
  // (Premultiplied.)
  gl_FragColor = vec4(min(col, vec3(1.0)), clamp(cover, 0.0, 1.0));
}`;

export class ThreatRing {
  readonly el: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null;
  private prog: WebGLProgram | null = null;
  private u: Record<string, WebGLUniformLocation | null> = {};
  /** How much each mark's showing (0-1, eased), so they fade in and out. */
  private shown = new Map<Gunner | Missile, number>();
  private clock = 0;
  private inv = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private marks = new Float32Array(MAX * 4);
  private fires = new Float32Array(MAX);

  constructor() {
    this.el = document.createElement('canvas');
    this.el.id = 'threat';
    this.gl = this.el.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
    const gl = this.gl;
    if (!gl) return;
    const shader = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error('soar: the detection ring\'s shader', gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.error('soar: the detection ring\'s shader', gl.getProgramInfoLog(prog)); return; }
    this.prog = prog;
    gl.useProgram(prog);
    // (One triangle over the ring's viewport.)
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    for (const n of ['uCentre', 'uR', 'uTime', 'uCount', 'uMark', 'uFire']) this.u[n] = gl.getUniformLocation(prog, n);
  }

  reset() { this.shown.clear(); }

  /** Each frame: the ring over the picture (`over`: the canvas it's drawn over), from the camera. */
  update(gunners: Gunners, camera: THREE.Camera, over: HTMLCanvasElement, dt: number, on = true) {
    this.clock += dt;
    const gl = this.gl;
    if (!gl || !this.prog) return;
    const r = over.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
    if (this.el.width !== W || this.el.height !== H) { this.el.width = W; this.el.height = H; }
    Object.assign(this.el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    if (!on) this.reset();
    this.inv.copy(camera.quaternion).invert();
    /** Where on the ring something is (radians clockwise from the top): its bearing from the camera, about the camera's own up. */
    const bearing = (p: readonly number[]) => {
      const v = this.v.set(p[0] - camera.position.x, p[1] - camera.position.y, p[2] - camera.position.z).applyQuaternion(this.inv);
      return Math.atan2(v.x, -v.z);
    };
    const ease = (k: Gunner | Missile, want: number) => {
      const was = this.shown.get(k) ?? 0, now = was + (want - was) * (1 - Math.exp(-dt * (want > was ? 12 : 4)));
      if (now < 0.01 && want === 0) this.shown.delete(k); else this.shown.set(k, now);
      return now;
    };
    let n = 0;
    const add = (angle: number, danger: number, show: number, kind: number, fire: number) => {
      if (n >= MAX || show < 0.01) return;
      this.marks.set([angle, danger, show, kind], n * 4); this.fires[n] = fire; n++;
    };
    if (on) {
      // The gunners with her in sight (and any still fading out).
      for (const g of gunners.awake) {
        const seeing = g.sees && g.down === 0 && !g.pinned && gunners.grounded(g);
        if (!seeing && !this.shown.has(g)) continue;
        const show = ease(g, seeing ? 1 : 0);
        const firing = g.burst > 0 || (g.kind === 'rocket' && !!g.missile && g.since < 0.6);
        const danger = firing ? 1 : Math.max(0.05, Math.min(1, g.aim));
        add(bearing([g.pos[0], g.pos[1] + 1.4, g.pos[2]]), danger, show, g.kind === 'rocket' ? 1 : 0, firing ? 1 : 0);
      }
      // Missiles after her: the nearer, the more dangerous.
      for (const m of gunners.missiles) {
        const d = Math.hypot(m.pos[0] - camera.position.x, m.pos[1] - camera.position.y, m.pos[2] - camera.position.z);
        const show = ease(m, m.age < MISSILE_TRACK_TIME && d < MISSILE_SEEN ? 1 : 0);
        add(bearing(m.pos), 1 - Math.min(1, d / MISSILE_SEEN), show, 2, 0);
      }
      for (const k of [...this.shown.keys()]) if ('owner' in k && !gunners.missiles.includes(k)) this.shown.delete(k);
    }
    // The clear covers the whole canvas even when the previous viewport was smaller.
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (n === 0) return;
    gl.useProgram(this.prog);
    const R = Math.max(64, Math.min(110, Math.min(r.width, r.height) * 0.14)) * dpr;
    // Two radii leave room for the outer arrowheads and their glow. gl_FragCoord stays in canvas pixels.
    const x = Math.max(0, Math.floor(W / 2 - 2 * R)), y = Math.max(0, Math.floor(H / 2 - 2 * R));
    gl.viewport(x, y, W - 2 * x, H - 2 * y);
    gl.uniform2f(this.u.uCentre, W / 2, H / 2);
    gl.uniform1f(this.u.uR, R);
    gl.uniform1f(this.u.uTime, this.clock);
    gl.uniform1i(this.u.uCount, n);
    gl.uniform4fv(this.u.uMark, this.marks);
    gl.uniform1fv(this.u.uFire, this.fires);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
