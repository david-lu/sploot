import { layout } from './mobile';
import type { CloudRequest, CloudResult } from './cloudWorker';
import type { CloudsEffect } from './cloudvol';
import { el, type Panel } from './panel';
import type { World } from './world';

/** Keep previews local to this session and independent of the saved look. */
export function cloudGeneratorPanel(panel: Panel, world: World, effect: CloudsEffect) {
  const original = world.clouds;
  const section = panel.section('Cloud generator');
  const seed = el('input', {
    type: 'text', ariaLabel: 'Cloud seed', placeholder: 'Random seed', inputMode: 'numeric', autoComplete: 'off',
    title: 'Leave blank for a new sky each time, or enter a seed to repeat a layout.',
  });
  const row = el('div', { className: 'cloud-actions' }, seed);
  const status = el('span', { role: 'status' }, 'Original sky');
  const info = el('div', { className: 'cloud-actions' }, status);
  section.append(row, info);
  const generate = panel.button(row, {
    label: 'Generate clouds', tip: 'Preview new clouds around the city. The map and your position stay the same.',
    click: () => {
      const input = seed.value.trim();
      if (input && (!/^\d+$/.test(input) || Number(input) > 0xffffffff)) {
        seed.setCustomValidity('Enter a whole number from 0 to 4294967295 or leave blank.');
        seed.reportValidity();
        return;
      }
      const value = input ? Number(input) : Math.floor(Math.random() * 1000000);
      const { size, blocks, updrafts } = world;
      void preview({ seed: value, map: { size, blocks, updrafts } });
    },
  });
  const restore = panel.button(info, {
    label: 'Restore original', tip: 'Return to the clouds from the start of this session.',
    click: () => void preview({ original }),
  });
  restore.disabled = true;
  seed.oninput = () => seed.setCustomValidity('');
  seed.onkeydown = e => { if (e.key === 'Enter') generate.click(); };

  async function preview(request: CloudRequest) {
    seed.disabled = generate.disabled = restore.disabled = true;
    status.textContent = 'seed' in request ? 'Generating…' : 'Restoring…';
    try {
      const { baked, clouds } = await prepare(request);
      effect.replaceClouds(baked);
      world.clouds = 'seed' in request ? clouds : original;
      status.textContent = 'seed' in request ? 'Seed ' + request.seed : 'Original sky';
    } catch (error) {
      console.error('Could not prepare clouds', error);
      status.textContent = 'Couldn’t load clouds';
    } finally {
      seed.disabled = generate.disabled = false;
      restore.disabled = world.clouds === original;
    }
  }
}

async function prepare(request: CloudRequest) {
  const worker = new Worker(new URL('./cloudWorker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<CloudResult>((resolve, reject) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = worker.onmessageerror = reject;
      worker.postMessage({ ...request, compact: !!layout });
    });
  } finally {
    worker.terminate();
  }
}
