import { buildField } from './distanceField';

export interface FieldRequest {
  origin: [number, number, number];
  /** Every piece that reaches the grid. */
  ids: number[];
  /** Triangles of the pieces the worker does not hold yet. */
  added: { id: number; triangles: Float32Array }[];
}

const pieces = new Map<number, Float32Array>();
self.onmessage = ({ data }: MessageEvent<FieldRequest>) => {
  for (const { id, triangles } of data.added) pieces.set(id, triangles);
  const held = new Set(data.ids);
  for (const id of pieces.keys()) if (!held.has(id)) pieces.delete(id);
  const bytes = buildField(data.ids.map(id => pieces.get(id)!), data.origin);
  self.postMessage({ origin: data.origin, bytes }, { transfer: [bytes.buffer] });
};
