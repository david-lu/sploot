import { Box3, FrontSide, InstancedMesh, Matrix4, PerspectiveCamera, Vector3 } from 'three';

// At street level even a single slab underfoot can hide hundreds of
// storeys. Use the triangles actually drawn, never a solid proxy for
// a building with windows, broken floors or a dissolving LOD.
const LIMIT = 8;
const RADIUS = 11, SLACK = 3;
class Cone {
  readonly face = new Vector3();
  readonly sides = Array.from({ length: 4 }, () => new Vector3());
  count = 0;
  depth = 0;
  score = 0;

  contains(point: Vector3) {
    for (let i = 0; i < this.count; i++) if (this.sides[i].dot(point) >= 0) return false;
    return true;
  }
}

// Largest signed distance over all eight corners, relative to the eye.
function support(n: Vector3, { min, max }: Box3, eye: Vector3) {
  return n.x * ((n.x > 0 ? max.x : min.x) - eye.x)
       + n.y * ((n.y > 0 ? max.y : min.y) - eye.y)
       + n.z * ((n.z > 0 ? max.z : min.z) - eye.z);
}

export class CityOcclusion {
  private readonly cones = Array.from({ length: LIMIT + 1 }, () => new Cone());
  private readonly probes = Array.from({ length: 24 }, () => new Vector3());
  private readonly points = Array.from({ length: 4 }, () => new Vector3());
  private readonly edge = new Vector3();
  private readonly eye = new Vector3();
  private readonly transform = new Matrix4();
  private readonly nearby = new WeakMap<Matrix4, { eye: Vector3; faces: number[] }>();
  private count = 0;
  private near = 0;
  private radiusSq = 0;

  begin(camera: PerspectiveCamera, visible: { box: Box3 }[]) {
    this.count = 0;
    const p = camera.projectionMatrix.elements;
    if (!visible.length || p[8] || p[9] || !(p[0] > 0 && p[5] > 0)) return false;
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    // Keep the entire near rectangle on the camera side of each face.
    this.near = Math.max(0.65, camera.near * Math.hypot(1, 1 / p[0], 1 / p[5]) + 0.2);
    // distantPaint may cut into the silhouette at a span of 145 m.
    this.radiusSq = Math.min(64, 65 * p[5], camera.far) ** 2;
    // These directions only rank useful faces. Rejection below always
    // tests the full box behind a single opaque face in the current frame.
    const stride = visible.length / this.probes.length;
    for (let i = 0; i < this.probes.length; i++) {
      visible[Math.floor((i + 0.5) * stride)].box.getCenter(this.probes[i]).sub(this.eye);
    }
    return true;
  }

  consider(mesh: InstancedMesh, matrix: Matrix4, unpack?: Matrix4) {
    const mat = mesh.material, g = mesh.geometry, index = g.index?.array;
    if (Array.isArray(mat) || !mat.visible || mat.side !== FrontSide || !mat.depthWrite
        || mat.transparent || mat.alphaTest || mat.alphaHash || mat.opacity !== 1 || mat.clippingPlanes?.length
        || ('alphaMap' in mat && mat.alphaMap) || ('wireframe' in mat && mat.wireframe)
        || !index || g.drawRange.start || g.drawRange.count < index.length) return;
    const m = this.transform.copy(matrix), at = g.attributes.position;
    if (unpack) m.multiply(unpack);
    m.elements[12] -= this.eye.x;
    m.elements[13] -= this.eye.y;
    m.elements[14] -= this.eye.z;
    const [a, b, c, d] = this.points;
    // The storey and its full-detail index are immutable. Keep just
    // offsets near the eye, never the actual visibility decision.
    let cache = this.nearby.get(matrix);
    if (!cache) {
      cache = { eye: new Vector3(Infinity, 0, 0), faces: [] };
      this.nearby.set(matrix, cache);
    }
    const faces = cache.faces;
    if (cache.eye.distanceToSquared(this.eye) > SLACK * SLACK) {
      cache.eye.copy(this.eye);
      faces.length = 0;
      for (let i = 0; i < index.length; i += 3) {
        a.fromBufferAttribute(at, index[i]).applyMatrix4(m);
        if (a.lengthSq() > (RADIUS + SLACK) ** 2) continue;
        b.fromBufferAttribute(at, index[i + 1]).applyMatrix4(m);
        c.fromBufferAttribute(at, index[i + 2]).applyMatrix4(m);
        if (this.edge.subVectors(b, a).cross(c.sub(a)).lengthSq() >= 0.64) faces.push(i);
      }
    }
    const rangeSq = Math.min(RADIUS * RADIUS, this.radiusSq);
    for (let k = 0; k < faces.length; k++) {
      const i = faces[k];
      a.fromBufferAttribute(at, index[i]).applyMatrix4(m);
      if (a.lengthSq() > rangeSq) continue;
      b.fromBufferAttribute(at, index[i + 1]).applyMatrix4(m);
      c.fromBufferAttribute(at, index[i + 2]).applyMatrix4(m);
      if (b.lengthSq() > this.radiusSq || c.lengthSq() > this.radiusSq) continue;
      const cone = this.cones[LIMIT];
      const n = cone.face.subVectors(b, a).cross(this.edge.subVectors(c, a));
      cone.depth = -n.normalize().dot(a);
      if (!(cone.depth > this.near && cone.depth < 12)) continue;
      cone.count = 3;
      // Only join consecutive indexed triangles sharing their diagonal
      // when the fourth vertex closes an exact parallelogram.
      if (index[i + 3] === index[i] && index[i + 4] === index[i + 2]) {
        d.fromBufferAttribute(at, index[i + 5]).applyMatrix4(m);
        if (d.lengthSq() <= this.radiusSq && this.edge.subVectors(d, a).add(b).sub(c).lengthSq() < 1e-16) {
          cone.count = 4;
          if (faces[k + 1] === i + 3) k++;
        }
      }
      for (let j = 0; j < cone.count; j++) {
        cone.sides[j].crossVectors(this.points[j], this.points[(j + 1) % cone.count]).normalize();
      }
      cone.score = 0;
      for (const probe of this.probes) if (cone.contains(probe)) cone.score++;
      if (!cone.score || (this.count === LIMIT && cone.score <= this.cones[LIMIT - 1].score)) continue;
      const last = Math.min(this.count, LIMIT - 1);
      this.cones[LIMIT] = this.cones[last];
      let slot = last;
      while (slot > 0 && this.cones[slot - 1].score < cone.score) {
        this.cones[slot] = this.cones[slot - 1];
        slot--;
      }
      this.cones[slot] = cone;
      this.count = last + 1;
    }
  }

  hidden(box: Box3, distance: number, reach: number) {
    // Never remove a potential occluder. Leave room for rounding in
    // instanced matrices and for subpixel coverage at the silhouette.
    if (distance <= 15) return false;
    const margin = 0.04 + 0.003 * (distance + 2 * reach);
    faces: for (let i = 0; i < this.count; i++) {
      const cone = this.cones[i];
      if (!(support(cone.face, box, this.eye) < -cone.depth - 0.4)) continue;
      for (let j = 0; j < cone.count; j++) {
        if (!(support(cone.sides[j], box, this.eye) < -margin)) continue faces;
      }
      return true;
    }
    return false;
  }
}
