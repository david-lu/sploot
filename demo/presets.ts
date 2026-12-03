import { defaultBrush, type BrushSettings } from '../src';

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

/** Your saved presets, by name, kept in this browser. */
export function userPresets(): Record<string, BrushSettings> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    migrate(v);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function store(all: Record<string, BrushSettings>) {
  try {
    if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all));
    else localStorage.removeItem(KEY);  // none of yours: nothing kept
    return true;
  } catch {
    return false;  // full or private mode
  }
}

/** Save brush settings (with their `effects`, the preset's look) under a name (replacing one of that name); false if they couldn't be kept. */
export function saveUserPreset(name: string, brush: BrushSettings) {
  return store({ ...userPresets(), [name]: JSON.parse(JSON.stringify(brush)) });
}

export function deleteUserPreset(name: string) {
  const all = userPresets();
  delete all[name];
  store(all);
}

/** A preset menu value as brush settings: your preset's (over the defaults, with its effects: none if it was saved without), or the built-in preset's name. */
export function resolvePreset(value: string): BrushSettings | string | null {
  if (!value.startsWith(USER)) return value;
  const p = userPresets()[value.slice(USER.length)];
  return p ? { ...defaultBrush, ...p, effects: p.effects ?? [] } : null;
}
