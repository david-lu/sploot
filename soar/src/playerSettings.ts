import type { HazeProfile } from './haze';
import { menuIndex } from './input';
import { applyLook, currentLook, SKIES } from './looks';
import { onOptimization, optimized, setOptimized } from './optimizations';
import { applyQuality, currentQuality, QUALITY_NAMES } from './quality';
import type { Options } from './share';
import { AMBIENT_SOUNDS, validAmbientSound } from './sound';

/** D-pad adjustments use the same change handlers as keyboard and touch. */
export function adjustSetting(control: Element | null, step: number) {
  if (control instanceof HTMLSelectElement) {
    const choices = Array.from(control.options).filter(option => !option.disabled);
    const i = choices.findIndex(option => option.selected);
    control.value = choices[menuIndex(i, step, choices.length)].value;
  } else if (control instanceof HTMLInputElement) {
    if (control.type === 'checkbox') control.checked = step > 0;
    else control.stepUp(step);
  } else return;
  control.dispatchEvent(new Event('change', { bubbles: true }));
}

/** The pause menu edits the same options as the sidebar, including custom
 * looks and temporary previews from shared links. */
export function playerSettings(dialog: HTMLDialogElement, canvas: HTMLCanvasElement, options: Options & { customHaze: HazeProfile | null }, refresh: () => void,
  debugMode: { get: () => boolean; set: (on: boolean) => void }) {
  function choices(id: string, names: readonly string[]) {
    const select = dialog.querySelector<HTMLSelectElement>(id)!;
    for (const name of names) select.add(new Option(name, name));
    return select;
  }
  const style = choices('#setting-style', Object.keys(SKIES));
  const quality = choices('#setting-quality', QUALITY_NAMES);
  const adaptive = dialog.querySelector<HTMLInputElement>('#setting-adaptive')!;
  // The same switch as the one in the debug sidebar, which saves it.
  const sceneScale = dialog.querySelector<HTMLInputElement>('#setting-scene-scale')!;
  sceneScale.disabled = canvas.dataset.renderer !== 'soar2';
  const showSceneScale = () => { sceneScale.checked = !sceneScale.disabled && optimized('sceneScale'); };
  onOptimization(showSceneScale);
  const fps = dialog.querySelector<HTMLInputElement>('#setting-fps')!;
  const size = dialog.querySelector('#render-size')!;
  // The buffer can change independently of the window when frame pacing kicks in.
  const showSize = () => { size.textContent = `${canvas.width} × ${canvas.height}`; };
  new MutationObserver(showSize).observe(canvas, { attributeFilter: ['width', 'height'] });
  showSize();
  const ambient = choices('#setting-ambient', AMBIENT_SOUNDS);
  const sound = dialog.querySelector<HTMLInputElement>('#setting-sound')!;
  const volume = dialog.querySelector<HTMLInputElement>('#setting-volume')!;
  const percent = dialog.querySelector('#volume-percent')!;
  const steering = dialog.querySelector<HTMLInputElement>('#setting-steering')!;
  const shake = dialog.querySelector<HTMLInputElement>('#setting-shake')!;
  const debug = dialog.querySelector<HTMLInputElement>('#setting-debug')!;

  // Preview the percentage while dragging. Apply the renderer settings once on release.
  const showVolume = () => { percent.textContent = volume.value + '%'; };
  volume.oninput = showVolume;
  dialog.addEventListener('change', ({ target }) => {
    if (target === style) applyLook(options, style.value);
    if (target === quality) {
      const preset = QUALITY_NAMES.find(name => name === quality.value);
      if (preset) applyQuality(options, preset);
    }
    if (target === adaptive) options.adaptiveSharpness = adaptive.checked;
    if (target === sceneScale) { setOptimized('sceneScale', sceneScale.checked); return; }
    if (target === fps) options.fps = fps.checked;
    if (target === ambient && validAmbientSound(ambient.value)) options.ambientSound = ambient.value;
    if (target === sound) options.sound = sound.checked;
    if (target === volume) options.volume = volume.valueAsNumber / 100;
    if (target === steering) options.steerWithCamera = steering.checked;
    if (target === shake) options.shake = shake.checked;
    // (Not one of the options: it's the page's mode, kept in the URL.)
    if (target === debug) { debugMode.set(debug.checked); return; }
    refresh();
  });

  return () => {
    style.value = currentLook(options);
    quality.value = currentQuality(options);
    adaptive.checked = options.adaptiveSharpness;
    showSceneScale();
    fps.checked = options.fps;
    ambient.value = options.ambientSound;
    sound.checked = options.sound;
    volume.valueAsNumber = options.volume * 100;
    showVolume();
    steering.checked = options.steerWithCamera;
    shake.checked = options.shake;
    debug.checked = debugMode.get();
  };
}
