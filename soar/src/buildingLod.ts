/** Approximate reductions in wall triangles across the nine baked models.
 * The middle meshes keep 96,433 of 161,054 triangles and the far ones 31,575. */
export const REDUCTIONS = ['Off', '40%', '40% → 80%', '80%'] as const;
export type Reduction = typeof REDUCTIONS[number];
export const BUILDING_DEFAULTS = {
  buildingReduction: '40% → 80%' as Reduction,
  simplifyAt: 0, lowPolyAt: 0,
};
export const LOD_LIMITS = { simplifyAt: 14000, lowPolyAt: 16000 };
export const BAND = 0.06;

export function validReduction(value: unknown): value is Reduction {
  return REDUCTIONS.some(choice => value === choice);
}

export function validLodDistance(value: unknown, key: keyof typeof LOD_LIMITS): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= LOD_LIMITS[key];
}

// Each dissolve draws two meshes. Keep the bands disjoint even when
// changing a preset or dragging one distance through the other.
function lowPolyMinimum(near: number) {
  return Math.ceil(near * (1 + BAND) / (1 - BAND));
}

export interface BuildingLevels {
  near: number;
  far: number;
  /** The mesh reached at the first transition. Infinity disables a transition. */
  next: 1 | 2;
}

/** The far walls can be reached directly or after the middle mesh. */
export function usesFarWalls(levels: BuildingLevels) {
  return levels.next === 2 || Number.isFinite(levels.far);
}

/** Zero follows the automatic detail scale. Explicit distances are in metres
 * from the storey bounds and ignore the scale. */
export function buildingLevels(detail: number, meshPercent: number, overrides = BUILDING_DEFAULTS): BuildingLevels {
  const scale = detail * (meshPercent / 100);
  const { buildingReduction, simplifyAt, lowPolyAt } = overrides;
  const stepped = buildingReduction === '40% → 80%';
  const near = buildingReduction === 'Off' ? Infinity : simplifyAt || 900 * scale;
  const next = buildingReduction === '80%' ? 2 : 1;
  const far = stepped ? Math.max(lowPolyMinimum(near), lowPolyAt || 2600 * scale) : Infinity;
  return { near, far, next };
}

// Keep the last dissolve well outside the user's far-wall transition,
// including a direct switch to the far mesh. Off and 40% never reach it.
export function skylineDistance({ near, far, next }: BuildingLevels) {
  return Math.max(1800, (next === 2 ? near : far) * 2.1);
}

export function detailShare(distance: number, centre: number) {
  if (distance <= centre * (1 - BAND)) return 1;
  if (distance >= centre * (1 + BAND)) return 0;
  const t = (centre * (1 + BAND) - distance) / (2 * BAND * centre);
  return t * t * (3 - 2 * t);
}
