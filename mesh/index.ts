import type { Model } from './model';
import { defaults, meshToSplats, type MeshOptions } from './sample';
import { MeshSurface } from './surface';

export { loadModel, prepareModel, type Model } from './model';
export { defaults, meshToSplats, type MeshOptions } from './sample';
export { MeshSurface } from './surface';

/** Keep the samples and clipping geometry together. Pass both to setSplats. */
export function convertMesh(model: Model, options: MeshOptions = { ...defaults }) {
  const { data, spacing } = meshToSplats(model, options);
  return { data, surface: new MeshSurface(model, options, spacing) };
}
