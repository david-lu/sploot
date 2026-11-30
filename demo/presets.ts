import { defaultBrush, type BrushSettings } from '../src';

const KEY = 'sploot.presets';
/** Your presets' values in the preset menu (and the `preset` URL parameter) start with this. */
export const USER = 'user:';

/** Your saved presets, by name, kept in this browser. */
export function userPresets(): Record<string, BrushSettings> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function store(all: Record<string, BrushSettings>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;  // full or private mode
  }
}

/** Save brush settings under a name (replacing one of that name); false if they couldn't be kept. */
export function saveUserPreset(name: string, brush: BrushSettings) {
  return store({ ...userPresets(), [name]: JSON.parse(JSON.stringify(brush)) });
}

export function deleteUserPreset(name: string) {
  const all = userPresets();
  delete all[name];
  store(all);
}

/** A preset menu value as brush settings: your preset's (over the defaults), or the built-in preset's name. */
export function resolvePreset(value: string): BrushSettings | string | null {
  if (!value.startsWith(USER)) return value;
  const p = userPresets()[value.slice(USER.length)];
  return p ? { ...defaultBrush, ...p } : null;
}
