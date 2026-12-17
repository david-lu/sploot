import { hasShortcutModifier } from './input';
import { landscapeReady, layout, portrait } from './mobile';

const loading = document.querySelector<HTMLDialogElement>('#loading')!;
const message = loading.querySelector<HTMLElement>('#loading-status')!;
const track = loading.querySelector<HTMLElement>('.loading-track')!;
const retry = loading.querySelector('button')!;

function progress(label: string, fraction: number) {
  if (!retry.hidden) return; // Other downloads can finish after a failure.
  if (message.textContent !== label) message.textContent = label;
  const value = Math.round(100 * fraction);
  track.setAttribute('aria-valuenow', String(value));
  track.style.setProperty('--progress', value + '%');
}

// The modal makes the HUD and panel inert. Keep window shortcuts (including
// fullscreen on Tab) from firing while the game is still loading, too.
function blockKeys(event: KeyboardEvent) {
  event.stopPropagation();
  if (retry.hidden && event.key === 'Tab' && !hasShortcutModifier(event)) event.preventDefault();
}
loading.showModal();
loading.addEventListener('cancel', event => event.preventDefault());
window.addEventListener('keydown', blockKeys, true);

if (layout && portrait) {
  document.documentElement.dataset.touch = layout;
  const rotate = document.querySelector<HTMLDialogElement>('#rotate')!;
  rotate.addEventListener('cancel', event => event.preventDefault());
  rotate.addEventListener('keydown', event => event.stopPropagation());
  const sync = () => {
    if (portrait?.matches) rotate.showModal();
    else rotate.close();
  };
  portrait.addEventListener('change', sync);
  sync();
}

async function start() {
  try {
    // Importing main constructs the world and the selected renderer.
    await landscapeReady();
    const game = await import('./main');
    await landscapeReady();
    await game.prepare(progress);
    await landscapeReady();
    progress('Ready', 1);
    // Let the browser present a complete frame under the opaque screen first.
    await new Promise(requestAnimationFrame);
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      await loading.animate({ opacity: [1, 0] }, { duration: 400, easing: 'ease-in-out' }).finished;
    }
    loading.close();
    loading.remove();
    window.removeEventListener('keydown', blockKeys, true);
    game.play();
  } catch (error) {
    console.error('Could not start Soar', error);
    track.hidden = true;
    message.textContent = 'Soar couldn’t load.';
    retry.hidden = false;
    retry.onclick = () => location.reload();
    retry.focus();
  }
}
void start();
