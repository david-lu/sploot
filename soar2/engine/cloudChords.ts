import * as THREE from 'three';
import { BALL_STRIDE, type Balls } from '../../soar/src/cloudBake';
import type { CloudsEffect } from '../../soar/src/cloudvol';

export interface CloudGrid {
  data: Uint8Array;
  width: number;
  height: number;
  depth: number;
}

// Enclose the support of every texel which can pass the water() test.
// Linear interpolation reaches one texel from the centre on each side.
// The enclosing ellipsoid of a box has radii sqrt(3) times its half extents.
// This bounds the smooth union, including all the small satellite puffs.
export function cloudBounds(grid: CloudGrid, lo: THREE.Vector3, hi: THREE.Vector3) {
  const { data, width: ny, height: nx, depth: nz } = grid; // field order is y, x, z
  const dx = (hi.x - lo.x) / nx, dy = (hi.y - lo.y) / ny, dz = (hi.z - lo.z) / nz;
  const block = 6;
  const maxCount = Math.ceil(nx / block) * Math.ceil(ny / block) * Math.ceil(nz / block);
  const bounds = new Float32Array(6 * maxCount);
  let at = 0;
  for (let z = 0; z < nz; z += block) for (let x = 0; x < nx; x += block) for (let y = 0; y < ny; y += block) {
    let x0 = nx, x1 = -1, y0 = ny, y1 = -1, z0 = nz, z1 = -1;
    for (let k = z; k < z + block && k < nz; ++k) for (let i = x; i < x + block && i < nx; ++i) {
      const base = (k * nx + i) * ny;
      for (let j = y; j < y + block && j < ny; ++j) {
        if (data[base + j] <= 255 * 0.26) continue; // emptyField in cloudLight.ts
        x0 = Math.min(x0, i); x1 = Math.max(x1, i);
        y0 = Math.min(y0, j); y1 = Math.max(y1, j);
        z0 = Math.min(z0, k); z1 = Math.max(z1, k);
      }
    }
    if (x1 < 0) continue;
    bounds[at++] = lo.x + (x0 + x1 + 1) * 0.5 * dx;
    bounds[at++] = lo.y + (y0 + y1 + 1) * 0.5 * dy;
    bounds[at++] = lo.z + (z0 + z1 + 1) * 0.5 * dz;
    bounds[at++] = (x1 - x0 + 2) * (Math.sqrt(3) * 0.5) * dx;
    bounds[at++] = (y1 - y0 + 2) * (Math.sqrt(3) * 0.5) * dy;
    bounds[at++] = (z1 - z0 + 2) * (Math.sqrt(3) * 0.5) * dz;
  }
  return bounds.slice(0, at);
}

// The six-sample comparison uses individual puffs. Leave smaller folds
// to the trilinear field and the existing world-space brush shader.
function individualPuffs(balls: Balls) {
  const b = balls.data, data = new Float32Array(balls.radius.length * 6);
  let n = 0;
  for (let i = 0; i < balls.radius.length; i++) {
    const at = i * BALL_STRIDE;
    if (Math.min(b[at + 4], b[at + 5], b[at + 6]) < 18) continue;
    for (let j = 0; j < 3; j++) {
      data[n + j] = b[at + j];
      data[n + 3 + j] = b[at + j + 4];
    }
    n += 6;
  }
  return data.slice(0, n);
}

// A bounding rectangle only schedules fragments. The projected shape and the
// depths of its shells come from the quadratic in the fragment shader.
const vertexShader = /* glsl */ `
  attribute vec3 centre, radii;
  uniform mat4 ccViewInv, ccProjInv;
  uniform float hazeFar;
  flat varying vec3 offset, stretch;
  flat varying vec4 shells;
  varying vec3 direction;
  void main() {
    mat3 basis = mat3(ccViewInv);
    vec3 delta = centre - ccViewInv[3].xyz;
    vec3 v = delta * basis;
    #ifdef PUFF_SHELLS
    float radius = min(radii.x, min(radii.y, radii.z));
    vec4 scale = max(vec4(0.), 1. - vec4(-5., 3., 11., 21.) / radius);
    vec3 axes = radii * scale.x;
    #else
    vec4 scale = vec4(1.);
    vec3 axes = radii;
    #endif
    vec3 halfBox = vec3(length(basis[0]*axes),length(basis[1]*axes),length(basis[2]*axes));
    vec3 farCorner = max(abs(v)-halfBox, 0.);
    if (-v.z+halfBox.z <= 0. || dot(farCorner,farCorner) >= hazeFar*hazeFar) {
      gl_Position = vec4(2.,2.,2.,1.);
      return;
    }
    vec2 focal = vec2(ccProjInv[0][0],ccProjInv[1][1]);
    vec2 side = position.xy;
    vec2 edge = v.xy + side * halfBox.xy;
    vec2 z = max(vec2(0.0001), -v.z - sign(side * edge) * halfBox.z);
    vec2 projected = clamp(edge/(z*focal), -1., 1.);
    gl_Position = vec4(projected,0.,1.);
    direction = basis * vec3(projected*focal,-1.);
    stretch = 1./radii;
    offset = delta * stretch;
    shells = scale * scale;
  }
`;

const fragmentShader = /* glsl */ `
  flat varying vec3 offset, stretch;
  flat varying vec4 shells;
  varying vec3 direction;
  void main() {
    // Normalize the ellipsoid into a unit sphere. The closest point form
    // avoids subtracting nearly equal squared distances at the horizon.
    vec3 ray = normalize(direction) * stretch;
    float invA = 1. / dot(ray, ray);
    float mid = dot(offset, ray) * invA;
    vec3 miss = offset - mid * ray;
    #ifdef PUFF_SHELLS
    vec4 h2 = (shells - dot(miss, miss)) * invA;
    vec4 halfChord = sqrt(max(h2,0.));
    vec4 entry = max(vec4(2.), mid - halfChord);
    vec4 lengthInCloud = mid + halfChord - entry;
    // MAX of reciprocal depths gives the nearest crossing of the union
    // per shell. Overlapping puffs do not contribute opacity twice.
    gl_FragColor = step(vec4(0.001), lengthInCloud) / entry;
    #else
    float halfChord = sqrt(max(0., (1. - dot(miss, miss)) * invA));
    float first = max(2., mid - halfChord), last = mid + halfChord;
    if (last <= first) discard;
    // MAX blends the earliest entry and latest exit. Two additional
    // entries let a ray jump past gaps after a nearby wisp or bank.
    gl_FragColor = vec4(1. / first, step(200., last) / max(first, 200.),
                       step(1000., last) / max(first, 1000.), last);
    #endif
  }
`;

export class CloudChords {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, depthBuffer: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });
  readonly texture = this.target.texture;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private balls?: Balls;
  private readonly clear = new THREE.Color();

  constructor(private readonly clouds: CloudsEffect, private readonly shells: boolean) {
    const u = clouds.uniforms;
    const material = new THREE.ShaderMaterial({
      uniforms: { ccViewInv: u.get('ccViewInv')!, ccProjInv: u.get('ccProjInv')!, hazeFar: u.get('hazeFar')! },
      vertexShader, fragmentShader, defines: shells ? { PUFF_SHELLS: 1 } : {},
      depthWrite: false, depthTest: false, transparent: true,
      blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
    this.mesh = new THREE.Mesh(new THREE.InstancedBufferGeometry(), material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  private upload() {
    const field = this.clouds.field;
    this.balls = field.balls;
    const data = this.shells ? individualPuffs(field.balls)
      : cloudBounds(field.puffs.image as CloudGrid, field.puffMin, field.puffMax);
    this.mesh.geometry.dispose();
    const g = this.mesh.geometry = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1,-1,0, 1,-1,0, 1,1,0, -1,1,0], 3));
    g.setIndex([0,1,2, 0,2,3]);
    const packed = new THREE.InstancedInterleavedBuffer(data, 6);
    g.setAttribute('centre', new THREE.InterleavedBufferAttribute(packed, 3, 0));
    g.setAttribute('radii', new THREE.InterleavedBufferAttribute(packed, 3, 3));
    g.instanceCount = data.length / 6;
  }

  draw(r: THREE.WebGLRenderer, w: number, h: number) {
    if (this.balls !== this.clouds.field.balls) this.upload();
    this.target.setSize(w, h);
    const alpha = r.getClearAlpha(), auto = r.autoClear;
    r.getClearColor(this.clear);
    try {
      r.setRenderTarget(this.target);
      r.autoClear = false;
      r.setClearColor(0, 0);
      r.clearColor();
      if (this.mesh.geometry.instanceCount) r.render(this.scene, this.camera);
    } finally {
      r.autoClear = auto;
      r.setClearColor(this.clear, alpha);
    }
  }

  dispose() {
    this.target.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
