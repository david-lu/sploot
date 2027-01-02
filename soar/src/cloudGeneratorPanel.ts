import { prepareClouds } from './prepareClouds';
import type { CloudsEffect } from './cloudvol';
import { el, type Panel } from './panel';
import type { Cloud, Vec3, World } from './world';

type View = { pos: Vec3; pitch: number };

// A clear patch of sky to orbit one real bank. Keep the lower deck and
// the city in view. The two default seeds show the wide side in daylight.
const studies = {
  'Rising tower': { profile: 'tower', seed: 23, x: -2380, width: 1460, height: 949, pitch: -7 },
  'Stepped bank': { profile: 'bank', seed: 31, x: 2470, width: 1900, height: 893, pitch: -4 },
} as const;

/** Keep previews local to this session and independent of the saved look. */
export function cloudGeneratorPanel(panel: Panel, world: World, effect: CloudsEffect, view: (at?: View) => void) {
  const original = world.clouds;
  const section = panel.section('Cloud generator');
  const seed = el('input', {
    type: 'text', ariaLabel: 'Cloud seed', placeholder: 'Random seed', inputMode: 'numeric', autoComplete: 'off',
    title: 'Enter a seed to repeat a layout. Leave blank for a new sky or the example for this shape.',
  });
  const row = el('div', { className: 'cloud-actions' }, seed);
  const status = el('span', { role: 'status' }, 'Original sky');
  const info = el('div', { className: 'cloud-actions' }, status);
  const mixed = 'Mixed sky';
  const skyTip = 'Preview new clouds around the city. The map and your position stay the same.';
  let study: (typeof studies)[keyof typeof studies] | undefined;
  const shape = panel.choice(section, {
    label: 'Cloud preview', tip: 'Generate a whole sky or fly around one cloud in noclip. Restore original returns to your position.',
    choices: [mixed, ...Object.keys(studies)], none: false, value: mixed,
    set: v => {
      study = studies[v as keyof typeof studies];
      seed.placeholder = study ? 'Example ' + study.seed : 'Random seed';
      generate.textContent = study ? 'View in noclip' : 'Generate clouds';
      generate.title = study ? 'Move to a clear view of this cloud. Restore original to return.' : skyTip;
    },
  });
  section.append(row, info);
  const generate = panel.button(row, {
    label: 'Generate clouds', tip: skyTip,
    click: () => {
      const input = seed.value.trim();
      if (input && (!/^\d+$/.test(input) || Number(input) > 0xffffffff)) {
        seed.setCustomValidity('Enter a whole number from 0 to 4294967295 or leave blank.');
        seed.reportValidity();
        return;
      }
      void preview(input ? Number(input) : study?.seed ?? Math.floor(Math.random() * 1000000));
    },
  });
  const restore = panel.button(info, {
    label: 'Restore original', tip: 'Return to the original sky and leave any cloud study.',
    click: () => void preview(),
  });
  restore.disabled = true;
  seed.oninput = () => seed.setCustomValidity('');
  seed.onkeydown = e => { if (e.key === 'Enter') generate.click(); };

  async function preview(value?: number) {
    shape.disabled = seed.disabled = generate.disabled = restore.disabled = true;
    status.textContent = value === undefined ? 'Restoring…' : 'Generating…';
    try {
      const { size, blocks, updrafts } = world;
      let at: View | undefined;
      let layout = original;
      if (study && value !== undefined) {
        const { x, width, height, profile, pitch } = study;
        const z = -5320, base = 1740, r = width / 2;
        const bank: Cloud = {
          shape: 'heap', profile, seed: value,
          min: [x - r, base, z - r], max: [x + r, base + height, z + r],
        };
        layout = [bank, ...original.filter(b => b.min[1] <= 600 || b.min[2] > 1600)];
        at = { pos: [x + 0.053 * width, base + 270, z + 1.53 * width], pitch };
      }
      const { baked, clouds } = await prepareClouds(value === undefined || at
        ? { original: layout }
        : { seed: value, map: { size, blocks, updrafts } });
      effect.replaceClouds(baked);
      world.clouds = value === undefined ? original : clouds;
      view(at);
      status.textContent = value === undefined ? 'Original sky' : 'Seed ' + value;
    } catch (error) {
      console.error('Could not prepare clouds', error);
      status.textContent = 'Couldn’t load clouds';
    } finally {
      shape.disabled = seed.disabled = generate.disabled = false;
      restore.disabled = world.clouds === original;
    }
  }
}
