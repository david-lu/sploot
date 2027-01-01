import * as THREE from 'three';
import type { CloudsEffect } from '../../soar/src/cloudvol';
import type { CloudGrid } from './cloudChords';

// Surface nets on the smooth union. One shared vertex per crossing cell,
// one quad around each crossing grid edge. Texels are stored y, x, z.
// bakePuffs pads the box with air. Include a virtual border to close off
// fields that still reach a face of the box at the coarsest voxel size.
export function cloudSurface(grid: CloudGrid, lo: THREE.Vector3, hi: THREE.Vector3, level = 0.32) {
  const { data, width: ny, height: nx, depth: nz } = grid;
  const dx = (hi.x - lo.x) / nx, dy = (hi.y - lo.y) / ny, dz = (hi.z - lo.z) / nz;
  const iso = Math.floor(255 * level) + 0.5;
  const row = ny + 1, plane = (nx + 1) * row;
  const cells = new Uint32Array(2 * plane);
  const points = new Float32Array(8);
  let vertices = new Float32Array(3 * 65536), indices = new Uint32Array(6 * 65536);
  let n = 0, count = 0;
  const sample = (x: number, y: number, z: number) =>
    x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz ? 0 : data[(z * nx + x) * ny + y];
  function quad(i: number, u: number, v: number) {
    if (count + 6 > indices.length) {
      const old = indices;
      indices = new Uint32Array(old.length * 2);
      indices.set(old);
    }
    // Cross(-u,-v) points out of a cell whose lower endpoint is inside.
    if (points[0] < iso) [u, v] = [v, u];
    const a = cells[i], b = cells[i - u], c = cells[i - u - v], d = cells[i - v];
    indices[count++] = a; indices[count++] = b; indices[count++] = c;
    indices[count++] = a; indices[count++] = c; indices[count++] = d;
  }
  for (let z = -1; z < nz; z++) {
    // Only this slice and its predecessor can share an edge.
    const layer = ((z + 1) & 1) * plane, back = layer ? plane : -plane;
    for (let x = -1; x < nx; x++) {
      points[2] = points[3] = points[6] = points[7] = 0;
      for (let y = -1; y < ny; y++) {
        points[0] = points[2]; points[1] = points[3];
        points[4] = points[6]; points[5] = points[7];
        points[2] = sample(x, y + 1, z); points[3] = sample(x + 1, y + 1, z);
        points[6] = sample(x, y + 1, z + 1); points[7] = sample(x + 1, y + 1, z + 1);
        const inside = points[0] > iso;
        if ((points[1] > iso) === inside && (points[2] > iso) === inside && (points[3] > iso) === inside &&
            (points[4] > iso) === inside && (points[5] > iso) === inside && (points[6] > iso) === inside &&
            (points[7] > iso) === inside) continue;
        let vx = 0, vy = 0, vz = 0, crossings = 0;
        for (let axis = 1; axis <= 4; axis *= 2) for (let c = 0; c < 8; c++) {
          if (c & axis) continue;
          const a = points[c], b = points[c + axis];
          if ((a > iso) === (b > iso)) continue;
          const t = (iso - a) / (b - a);
          vx += (c & 1) + (axis === 1 ? t : 0);
          vy += ((c >> 1) & 1) + (axis === 2 ? t : 0);
          vz += (c >> 2) + (axis === 4 ? t : 0);
          crossings++;
        }
        const i = layer + (x + 1) * row + y + 1;
        cells[i] = n / 3;
        if (n === vertices.length) {
          const old = vertices;
          vertices = new Float32Array(old.length * 2);
          vertices.set(old);
        }
        vertices[n++] = lo.x + (x + 0.5 + vx / crossings) * dx;
        vertices[n++] = lo.y + (y + 0.5 + vy / crossings) * dy;
        vertices[n++] = lo.z + (z + 0.5 + vz / crossings) * dz;
        if ((points[1] > iso) !== inside) quad(i, 1, back);
        if ((points[2] > iso) !== inside) quad(i, back, row);
        if ((points[4] > iso) !== inside) quad(i, row, 1);
      }
    }
  }
  return { vertices: vertices.slice(0, n), indices: indices.slice(0, count) };
}

const vertexShader = /* glsl */ `
  uniform mat4 ccViewInv, ccProjInv;
  varying vec3 offset;
  void main() {
    offset = position - ccViewInv[3].xyz;
    vec3 v = offset * mat3(ccViewInv);
    gl_Position = vec4(v.xy / vec2(ccProjInv[0][0], ccProjInv[1][1]), 0.1, -v.z);
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D previous;
  uniform int layer;
  varying vec3 offset;
  void main() {
    float d = length(offset);
    if (d < 2.) discard;
    if (layer > 0) {
      float last = texelFetch(previous, ivec2(gl_FragCoord.xy), 0).g;
      // Allow for rounding of the reciprocal in the half-float target.
      // Combine exits less than 16 m apart so grazing contacts don't
      // consume every layer. Keep their front faces for soft coverage.
      float gap = !gl_FrontFacing && layer == 1 ? 16. : 0.;
      if (last * (d - gap) <= 32.032) discard;
    }
    // MAX blending takes the nearest front and back independently.
    // From inside a bank the first crossing is a back face.
    // On the final peel take the furthest exit. A thin foreground
    // curl can then never remove the entire bank behind it.
    vec2 pair = gl_FrontFacing ? vec2(32. / d, 0.) : vec2(0., layer == 2 ? d : 32. / d);
    gl_FragColor = vec4(pair, 0., 1.);
  }
`;

export class CloudMesh {
  private readonly layers = Array.from({ length: 3 }, () => new THREE.WebGLRenderTarget(1, 1, {
    format: THREE.RGFormat, type: THREE.HalfFloatType, depthBuffer: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  }));
  readonly textures = this.layers.map(t => t.texture);
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera();
  private readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly clear = new THREE.Color();
  private revision = -1;

  constructor(private readonly clouds: CloudsEffect) {
    const u = clouds.uniforms;
    const material = new THREE.ShaderMaterial({
      uniforms: {
        ccViewInv: u.get('ccViewInv')!, ccProjInv: u.get('ccProjInv')!,
        previous: { value: null }, layer: { value: 0 },
      },
      vertexShader, fragmentShader, side: THREE.DoubleSide, forceSinglePass: true,
      depthWrite: false, depthTest: false, transparent: true, blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  draw(r: THREE.WebGLRenderer, w: number, h: number) {
    const { puffs, puffMin, puffMax } = this.clouds.field;
    if (this.revision !== puffs.version) {
      const { vertices, indices } = cloudSurface(puffs.image as CloudGrid, puffMin, puffMax);
      this.mesh.geometry.dispose();
      this.mesh.geometry = new THREE.BufferGeometry();
      this.mesh.geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
      this.mesh.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
      this.revision = puffs.version;
    }
    const alpha = r.getClearAlpha(), auto = r.autoClear, target = r.getRenderTarget();
    r.getClearColor(this.clear);
    try {
      r.autoClear = false;
      r.setClearColor(0, 0);
      const u = this.mesh.material.uniforms;
      for (let i = 0; i < this.layers.length; i++) {
        const dest = this.layers[i];
        dest.setSize(w, h);
        r.setRenderTarget(dest);
        r.clearColor();
        u.layer.value = i;
        u.previous.value = i ? this.textures[i - 1] : null;
        if (this.mesh.geometry.index!.count) r.render(this.scene, this.camera);
      }
    } finally {
      r.autoClear = auto;
      r.setClearColor(this.clear, alpha);
      r.setRenderTarget(target);
    }
  }

  dispose() {
    for (const layer of this.layers) layer.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
