import { defaultAnimation, defaultBrush, defaultCleanup, type AnimationOptions, type BrushSettings, type FloaterMethod } from '../src';

const KEY = 'sploot.presets';
/** Your presets' values in the preset menu (and the `preset` URL parameter) start with this. */
export const USER = 'user:';

// Presets saved before the renames: a tip's `texture` was the on/off for
// paint detail (now `detail`), and its texture was `pattern`, `patternMode`…
function migrate(v: unknown): void {
  if (!v || typeof v !== 'object') return;
  const o = v as Record<string, unknown>;
  if (typeof o.texture === 'boolean') { o.detail = o.texture; delete o.texture; }
  for (const k of Object.keys(o)) {
    if (k.startsWith('pattern')) { o['texture' + k.slice(7)] = o[k]; delete o[k]; }
    // Fill gaps was part of the brush (so of presets); it's apart now.
    if (/^fill(Gaps|Opacity|Spread|Softness|Texture)$/.test(k)) delete o[k];
  }
  Object.values(o).forEach(migrate);
}

/**
 * The rest of a preset's look, kept by the demo: the Animate and Cleanup &
 * simplify sections (the brush, its effects and volumetric are in the brush
 * settings). Not the Camera, Background or Rendering sections.
 */
export interface Look {
  /** Null: off. */
  animation: AnimationOptions | null;
  cleanup: { on: boolean; bleed: number; floaters: 'keep' | 'background' | 'remove'; floaterMethod: FloaterMethod;
    floaterSize: number; floaterSupport: number; floaterStd: number; floaterRadius: number; floaterDensity: number };
  simplify: { merge: boolean; amount: number; colorTolerance: number; smooth: boolean; smoothColor: number; smoothTolerance: number };
}

/** The look of the built-in presets, and of one of yours saved without it. */
export const defaultLook: Look = {
  // Keep large sky strokes as steady as small ones in both demos.
  animation: { ...defaultAnimation, turnBy: 'screen', sizeBy: 'screen' },
  cleanup: {
    on: true, bleed: 0.5, floaters: 'remove', floaterMethod: defaultCleanup.floaterMethod,
    floaterSize: defaultCleanup.floaterSize, floaterSupport: defaultCleanup.floaterSupport, floaterStd: defaultCleanup.floaterStd,
    floaterRadius: defaultCleanup.floaterRadius, floaterDensity: defaultCleanup.floaterDensity,
  },
  simplify: { merge: false, amount: 0.5, colorTolerance: 0.15, smooth: false, smoothColor: 0.5, smoothTolerance: 0.15 },
};

/** A preset as it's kept: its brush settings and the rest of its look. */
export type SavedPreset = BrushSettings & { look?: Partial<Look> };

/** Your saved presets, by name, kept in this browser. */
export function userPresets(): Record<string, SavedPreset> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    migrate(v);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function store(all: Record<string, SavedPreset>) {
  try {
    if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all));
    else localStorage.removeItem(KEY);  // none of yours: nothing kept
    return true;
  } catch {
    return false;  // full or private mode
  }
}

/** Save brush settings (with their `effects` and `volumetric`) and the rest of the look under a name (replacing one of that name); false if they couldn't be kept. */
export function saveUserPreset(name: string, brush: SavedPreset) {
  return store({ ...userPresets(), [name]: JSON.parse(JSON.stringify(brush)) });
}

export function deleteUserPreset(name: string) {
  const all = userPresets();
  delete all[name];
  store(all);
}

/** A preset menu value as brush settings: your preset's (over the defaults, with its effects and volumetric: none and off if it was saved without), or the built-in preset's name. */
export function resolvePreset(value: string): BrushSettings | string | null {
  if (!value.startsWith(USER)) return value;
  const p = userPresets()[value.slice(USER.length)];
  if (!p) return null;
  const { look: _, ...brush } = p;
  return { ...defaultBrush, ...brush, effects: p.effects ?? [], volumetric: p.volumetric ?? { enabled: false } };
}

/** A preset menu value's look: your preset's (over the defaults, for what it was saved without), or the defaults. */
export function presetLook(value: string): Look {
  const l = value.startsWith(USER) ? userPresets()[value.slice(USER.length)]?.look : undefined;
  const d = defaultLook;
  return {
    animation: l?.animation === undefined ? d.animation : l.animation,
    cleanup: { ...d.cleanup, ...l?.cleanup },
    simplify: { ...d.simplify, ...l?.simplify },
  };
}
