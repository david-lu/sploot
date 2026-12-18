/** Renderer inputs are immutable for the lifetime of a scene. All colour
 * and light values are linear RGB. Positions and lengths use world units. */
export type Vec3 = [number, number, number];
export interface Volume {
  origin: Vec3;
  extent: Vec3;
  dimensions: Vec3;
  density: Uint8Array<ArrayBuffer>; // x fastest, 0–255
  extinction: number; // inverse world units at full density
}
export interface Mesh {
  position: Float32Array;
  normal: Float32Array;
  albedo: Float32Array; // per vertex
  indices: Uint32Array;
  roughness: number;
  metallic: number;
  paintScale: number;
}
export interface World {
  meshes: Mesh[];
  volume?: Volume;
}
export interface Light {
  direction: Vec3;
  sun: Vec3; // perpendicular irradiance
  horizon: Vec3;
  zenith: Vec3;
  ground: Vec3;
}
export interface Camera {
  eye: Vec3;
  projectionView: Float32Array;
  inverseProjectionView: Float32Array;
}
export interface Style {
  cloudShadow: Vec3;
  cloudHalfTone: Vec3;
  cloudLight: Vec3;
  paint: number;
  exposure: number;
  haze: number;
  bounce: boolean;
  view: 'beauty' | 'indirect' | 'sun' | 'transmittance';
}

// Three vec4s per vertex. The raster and ray paths share this layout.
export const STRIDE = 12;
export function pack(world: World) {
  const { meshes, volume } = world;
  if (volume) {
    const [nx, ny, nz] = volume.dimensions;
    if (
      !volume.dimensions.every((n) => Number.isInteger(n) && n > 0) ||
      volume.density.length !== nx * ny * nz ||
      !volume.extent.every((v) => v > 0 && Number.isFinite(v)) ||
      !volume.origin.every(Number.isFinite) ||
      volume.extinction < 0 ||
      !Number.isFinite(volume.extinction)
    ) {
      throw new Error('Invalid density volume.');
    }
  }
  const count = meshes.reduce((s, m) => s + m.position.length / 3, 0);
  const length = meshes.reduce((s, m) => s + m.indices.length, 0);
  if (!count || !length) throw new Error('The scene needs at least one triangle.');
  const vertices = new Float32Array(STRIDE * count);
  const indices = new Uint32Array(length);
  let base = 0,
    at = 0;
  for (const mesh of meshes) {
    const { position, normal, albedo, roughness, metallic, paintScale } = mesh;
    if (
      position.length % 3 ||
      position.length !== normal.length ||
      position.length !== albedo.length ||
      mesh.indices.length % 3 ||
      !(paintScale > 0)
    )
      throw new Error('Invalid triangle data.');
    for (let i = 0; i < position.length; i += 3) {
      const v = (base + i / 3) * STRIDE;
      const len = Math.hypot(normal[i], normal[i + 1], normal[i + 2]);
      if (len < 1e-8) throw new Error('Invalid surface normal.');
      for (let a = 0; a < 3; ++a) {
        vertices[v + a] = position[i + a];
        vertices[v + 4 + a] = normal[i + a] / len;
        vertices[v + 8 + a] = Math.max(0, Math.min(albedo[i + a], 1));
      }
      vertices[v + 3] = Math.min(1, Math.max(0.045, roughness));
      vertices[v + 7] = Math.min(1, Math.max(0, metallic));
      vertices[v + 11] = paintScale;
    }
    for (const i of mesh.indices) {
      if (i >= position.length / 3) throw new Error('Out-of-range triangle index.');
      indices[at++] = base + i;
    }
    base += position.length / 3;
  }
  if (!vertices.every(Number.isFinite)) throw new Error('Non-finite mesh attribute.');
  return { vertices, indices };
}
