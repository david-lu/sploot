/**
 * The ring is centred on the camera, with ahead at the top. Each robot's yellow arc
 * grows with its own detection meter. It turns red on recognition and stays red
 * between attacks. Launchers have a second arc. Missiles get a separate arrowhead
 * that sharpens and blinks faster as they close.
 */
import * as THREE from 'three';
import { MISSILE_TRACK_TIME, type Gunners, type Missile } from './npcs';

/** The most marks drawn at once, and how far off (m) a missile's arrowhead starts to show. */
const MAX = 16, MISSILE_SEEN = 400;
// The tip, notch and halo fit within this chord of the arrow bearing.
// At SDF 0.4 even the widest glow is down to exp(-25). Inside it the
// forward distance is at least 0.86 and the lateral offset at most 0.52.
const ARROW_CHORD = 0.6;

const VERT = /* glsl */ `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = /* glsl */ `
precision highp float;
uniform vec2 uCentre;   // (device pixels, from the bottom left)
uniform float uR;       // the ring's radius (device pixels)
uniform int uCount;
// Unit direction on the ring, detection (or missile proximity), and kind
// (0 rifle, 1 launcher, 2 missile).
uniform vec4 uMark[${MAX}];
uniform vec3 uState[${MAX}]; // visibility, hostility, pulse

// A tapered core and a broader glow from the same distance calculation.
// x2 is the squared distance along the ring in units of the arc's half span.
vec2 arc(float x2, float y) {
  float y2 = y * y;
  return exp2(-vec2((x2 + y2) * (0.75 + 0.4 * x2), 0.65 * x2 + 0.065 * y2));
}

// Premultiplied colour. The halo shows through the soft edges of the core.
vec4 lightArc(vec2 intensity, vec3 colour, vec3 hot) {
  float core = intensity.x, glow = intensity.y * (1.0 - core);
  return vec4(colour * (core + glow) + (hot - colour) * core * core, core + glow);
}

void main() {
  vec2 p = (gl_FragCoord.xy - uCentre) / uR;
  float r = length(p);
  if (r < 0.5 || r > 1.7) discard;
  vec2 direction = p / r;
  vec3 col = vec3(0.0);
  float cover = 0.0;
  // Keep the strongest mark of each colour at each pixel. A whole crew at the
  // same bearing shouldn't turn a faint yellow mark white or drown out red.
  vec2 yellow = vec2(0.0), red = vec2(0.0);
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uCount) break;
    vec4 m = uMark[i];
    float k = m.z, kind = m.w, show = uState[i].x;
    if (kind < 1.5) {
      float span = mix(0.09, 0.34, k), width = mix(0.023, 0.045, k);
      // The chord between unit vectors avoids converting to angles per pixel.
      vec2 delta = direction - m.xy;
      float x2 = dot(delta, delta) / (span * span);
      if (x2 > 13.0) continue;
      vec2 mark = arc(x2, (r - 1.09) / width);
      if (kind > 0.5) mark = max(mark, arc(x2 / (0.65 * 0.65), (r - 0.94) / (width * 0.5)));
      mark.y *= 0.30 + 0.16 * uState[i].z;
      mark *= show * mix(0.32, 1.0, k);
      if (uState[i].y > 0.5) red = max(red, mark);
      else yellow = max(yellow, mark);
    } else {
      vec2 delta = direction - m.xy;
      if (dot(delta, delta) > ${ARROW_CHORD ** 2}) continue;
      float h = k * k;
      // A missile: an arrowhead outside the ring pointing out at it; sharper, brighter and blinking faster the
      // nearer it is (its danger).
      float blink = uState[i].z;
      float size = mix(0.1, 0.17, k), base = 1.3;
      // (Its frame: u out from the middle, v across, in ring radii, from the arrowhead's back.)
      float u = dot(p, m.xy) - base, v = dot(p, vec2(m.y, -m.x));
      // (Inside: between its two sides closing to the tip, and past the notch cut in its back.)
      float sdf = max(max(abs(v) - (size - u) * 0.75, u - size), abs(v) * 0.9 - u - 0.04);
      float soft = mix(0.05, 0.006, h);
      float tri = (1.0 - smoothstep(-soft, soft, sdf)) * show * mix(0.45, 1.0, k) * blink;
      vec3 mc = mix(vec3(1.0, 0.45, 0.25), vec3(1.0, 0.16, 0.1), k);
      float halo = max(sdf, 0.0) / mix(0.08, 0.03, h);
      float glow = exp(-halo * halo) * show * blink * 0.4;
      col += mc * (tri + glow * 0.5);
      cover = max(cover, max(tri, glow * 0.5));
    }
  }
  // Premultiplied, with hostile marks over yellow and arrows on top.
  vec4 alert = lightArc(red, vec3(1.0, 0.045, 0.015), vec3(1.0, 0.22, 0.16));
  vec4 watch = lightArc(yellow, vec3(1.0, 0.72, 0.01), vec3(1.0, 0.93, 0.22));
  gl_FragColor = vec4(col, cover) + (alert + watch * (1.0 - alert.a)) * (1.0 - cover);
}`;

export class ThreatRing {
  readonly el: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null;
  private prog: WebGLProgram | null = null;
  private u: Record<string, WebGLUniformLocation | null> = {};
  /** Missile arrows ease in and out. Robot arcs follow the simulation directly. */
  private shown = new Map<Missile, number>();
  private clock = 0;
  private inv = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private marks = new Float32Array(MAX * 4);
  private states = new Float32Array(MAX * 3);
  private drawn = false;
  private bounds?: DOMRectReadOnly;
  private pixelRatio = 0;
  private radius = 0;

  constructor(initial?: DOMRectReadOnly) {
    this.el = document.createElement('canvas');
    this.el.id = 'threat';
    // Setting a live WebGL canvas's width can wait for all queued GPU work.
    // Create the drawing buffer at its final size, before acquiring the context.
    if (initial) this.size(initial, Math.min(window.devicePixelRatio || 1, 2));
    this.gl = this.el.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false, depth: false });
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
    for (const n of ['uCentre', 'uR', 'uCount', 'uMark', 'uState']) this.u[n] = gl.getUniformLocation(prog, n);
  }

  reset() { this.shown.clear(); }

  /** Use the bounds captured at resize so HUD writes don't force a layout during combat. */
  update(gunners: Gunners, camera: THREE.Camera, r: DOMRectReadOnly, dt: number, on = true) {
    this.clock += dt;
    const gl = this.gl;
    if (!gl || !this.prog) return;
    if (!on) this.reset();
    this.inv.copy(camera.quaternion).invert();
    const ease = (k: Missile, want: number) => {
      const was = this.shown.get(k) ?? 0, now = was + (want - was) * (1 - Math.exp(-dt * (want > was ? 12 : 4)));
      if (now < 0.01 && want === 0) this.shown.delete(k); else this.shown.set(k, now);
      return now;
    };
    let n = 0;
    // Compute direction and animation once per mark. The top of the ring is camera forward.
    const add = (p: readonly number[], height: number, danger: number, show: number, kind: number, hostile: boolean, pulse: number) => {
      if (n >= MAX || show < 0.01) return;
      const v = this.v.set(p[0] - camera.position.x, p[1] + height - camera.position.y, p[2] - camera.position.z).applyQuaternion(this.inv);
      const len = Math.hypot(v.x, v.z);
      this.marks[n * 4] = len ? v.x / len : 0;
      this.marks[n * 4 + 1] = len ? -v.z / len : 1;
      this.marks[n * 4 + 2] = danger;
      this.marks[n * 4 + 3] = kind;
      this.states[n * 3] = show;
      this.states[n * 3 + 1] = +hostile;
      this.states[n * 3 + 2] = pulse;
      n++;
    };
    if (on) {
      // Give arrows and hostile robots first claim on the limited space.
      for (const m of gunners.missiles) {
        const d = Math.hypot(m.pos[0] - camera.position.x, m.pos[1] - camera.position.y, m.pos[2] - camera.position.z);
        const show = ease(m, m.age < MISSILE_TRACK_TIME && d < MISSILE_SEEN ? 1 : 0);
        const k = 1 - Math.min(1, d / MISSILE_SEEN);
        const blink = Math.sin(this.clock * (6 + 30 * k)) < -0.3 ? 1 - THREE.MathUtils.smoothstep(k, 0.1, 0.4) : 1;
        add(m.pos, 0, k, show, 2, false, blink);
      }
      for (const m of this.shown.keys()) if (!gunners.missiles.includes(m)) this.shown.delete(m);
      for (const hostile of [true, false]) for (const g of gunners.awake) {
        if (g.hostile !== hostile || !g.detection || g.down || g.pinned || !gunners.grounded(g)) continue;
        const firing = g.burst > 0 || (g.kind === 'rocket' && !!g.missile && g.since < 0.6);
        const show = Math.min(1, g.detection * 12);
        add(g.pos, 1.4, g.detection, show, g.kind === 'rocket' ? 1 : 0, hostile, firing ? 0.5 + 0.5 * Math.sin(this.clock * 28) : 0);
      }
    }
    // Draw once with zero marks to warm the program, then leave the empty overlay idle.
    if (!n && !this.drawn && this.bounds === r) return;
    this.drawn = n > 0;
    const first = !this.bounds;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (r !== this.bounds || dpr !== this.pixelRatio) this.resize(gl, r, dpr);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!n && !first) return;
    // Clear the old position first, then shade only the bounds of this
    // frame's marks, including mixed arcs and arrowheads.
    if (n) this.clipMarks(gl, n);
    gl.uniform1i(this.u.uCount, n);
    gl.uniform4fv(this.u.uMark, this.marks);
    gl.uniform3fv(this.u.uState, this.states);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (n) gl.disable(gl.SCISSOR_TEST);
  }

  private clipMarks(gl: WebGLRenderingContext, n: number) {
    let left = 1, right = -1, bottom = 1, top = -1;
    for (let i = 0; i < n * 4; i += 4) {
      const chord = this.marks[i + 3] === 2 ? ARROW_CHORD : Math.sqrt(13) * (0.09 + 0.25 * this.marks[i + 2]);
      const x = this.marks[i], y = this.marks[i + 1];
      left = Math.min(left, x - chord); right = Math.max(right, x + chord);
      bottom = Math.min(bottom, y - chord); top = Math.max(top, y + chord);
    }
    // The shader only visits radii from 0.5 to 1.7. Round outward
    // with a pixel of slack for the CPU and shader float difference.
    const min = (v: number) => Math.floor(v * (v < 0 ? 1.7 : 0.5) * this.radius) - 1;
    const x = min(left), y = min(bottom);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(this.el.width / 2 + x, this.el.height / 2 + y, -min(-right) - x, -min(-top) - y);
  }

  private size(r: DOMRectReadOnly, dpr: number) {
    const R = Math.max(64, Math.min(110, Math.min(r.width, r.height) * 0.14)) * dpr;
    this.radius = R;
    const side = Math.ceil(1.7 * R) * 2;
    const W = Math.min(side, Math.max(1, Math.round(r.width * dpr)));
    const H = Math.min(side, Math.max(1, Math.round(r.height * dpr)));
    if (this.el.width !== W) this.el.width = W;
    if (this.el.height !== H) this.el.height = H;
  }

  private resize(gl: WebGLRenderingContext, r: DOMRectReadOnly, dpr: number) {
    this.bounds = r;
    this.pixelRatio = dpr;
    this.size(r, dpr);
    const { width: W, height: H } = this.el;
    Object.assign(this.el.style, {
      left: `${r.left + (r.width - W / dpr) / 2}px`, top: `${r.top + (r.height - H / dpr) / 2}px`,
      width: `${W / dpr}px`, height: `${H / dpr}px`,
    });
    gl.viewport(0, 0, W, H);
    gl.uniform2f(this.u.uCentre, W / 2, H / 2);
    gl.uniform1f(this.u.uR, this.radius);
  }
}
