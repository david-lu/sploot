/** Minimal column-major mat4 / vec3 helpers (no dependencies). */

export type Vec3 = [number, number, number];

/** Map a current pixel (NDC x, y, 1, inverse view depth) to the
 * previous view's projected x, y and divisor. Depth zero is the sky. */
export function reprojection(view: Float32Array, proj: Float32Array, prev: Float32Array, oldProj: Float32Array) {
  // A camera cut can keep the centre pixel in place even when the
  // surroundings change completely. Reject large turns, rolls and zooms.
  if (Math.abs(proj[5] / oldProj[5] - 1) > 0.05 ||
      view[2] * prev[2] + view[6] * prev[6] + view[10] * prev[10] < 0.999 ||
      view[0] * prev[0] + view[4] * prev[4] + view[8] * prev[8] < 0.999) return undefined;
  // From view space to world by the transpose of the camera rotation,
  // then to the old view. Combine translations before uploading to the GPU.
  const m = new Float32Array(16);
  for (let i = 0; i < 3; i++) {
    const scale = i === 2 ? -1 : oldProj[5 * i];
    let shift = prev[12 + i];
    for (let j = 0; j < 3; j++) {
      const r = prev[i] * view[j] + prev[i + 4] * view[j + 4] + prev[i + 8] * view[j + 8];
      m[4 * j + i] = scale * r / (j === 2 ? -1 : proj[5 * j]);
      shift -= r * view[12 + j];
    }
    m[12 + i] = scale * shift;
  }
  return m;
}

export function perspective(fovy: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  return m;
}

export function lookAt(eye: Vec3, target: Vec3, up: Vec3): Float32Array {
  let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  let l = Math.hypot(zx, zy, zz) || 1;
  zx /= l; zy /= l; zz /= l;
  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  l = Math.hypot(xx, xy, xz) || 1;
  xx /= l; xy /= l; xz /= l;
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  const m = new Float32Array(16);
  m[0] = xx; m[1] = yx; m[2] = zx;
  m[4] = xy; m[5] = yy; m[6] = zy;
  m[8] = xz; m[9] = yz; m[10] = zz;
  m[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  m[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  m[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  m[15] = 1;
  return m;
}

export function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Rotate v around unit axis k by angle a (Rodrigues). */
export function rotateAround(v: Vec3, k: Vec3, a: number): Vec3 {
  const c = Math.cos(a), s = Math.sin(a);
  const kv = cross(k, v);
  const d = (k[0] * v[0] + k[1] * v[1] + k[2] * v[2]) * (1 - c);
  return [
    v[0] * c + kv[0] * s + k[0] * d,
    v[1] * c + kv[1] * s + k[1] * d,
    v[2] * c + kv[2] * s + k[2] * d,
  ];
}
