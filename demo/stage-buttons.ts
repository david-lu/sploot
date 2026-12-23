// The page's own pieces around the picture, the demo's and monet's: full
// screen, a saved picture, and the status line's count of strokes drawn.
import type { SplootViewer } from '../src';
import { fullscreenButton } from './fullscreen';
import { helpButton } from './popup';

/** All fullscreen gestures start mouse look. Scene clicks only start a drag. */
export function viewerFullscreen(btn: HTMLButtonElement, viewer: SplootViewer) {
  const { controls, canvas } = viewer;
  controls.firstPersonKey = null; // Handle Tab together with fullscreen.
  const toggle = fullscreenButton(btn, 'F', () => {
    // Give Tab and Space to the scene even when a button had focus.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    // Touch-only devices need the visible exit button and ordinary gestures.
    if (matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches) return;
    controls.firstPerson = true;
    return () => { controls.firstPerson = false; };
  });
  if (!toggle) return;
  btn.setAttribute('aria-keyshortcuts', 'F Tab');
  controls.onFirstPerson = on => document.documentElement.classList.toggle('mouse-look', on);
  window.addEventListener('keydown', e => {
    if (e.code !== 'Tab' || e.defaultPrevented || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target !== document.body && e.target !== document.documentElement && e.target !== canvas) return;
    e.preventDefault();
    if (!e.repeat) void toggle();
  });
}

/** A picture of the view as it is, at the canvas's full resolution, saved as a PNG named after the scene (`sceneName`) and the time. */
export function screenshotButton(btn: HTMLButtonElement, viewer: SplootViewer, sceneName: () => string) {
  // A picture of the view as it is, at the canvas's full resolution, saved as a PNG
  // named after the scene and the time.
  btn.onclick = async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const url = await viewer.snapshot('image/png');
      const base = sceneName().replace(/\.[a-z0-9]+$/i, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'sploot';
      const t = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const stamp = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}`;
      const a = document.createElement('a');
      a.href = url;
      a.download = `${base}-${stamp}.png`;
      a.click();
    } finally {
      btn.disabled = false;
    }
  };
}

/**
 * A status line, `el`: a message, or (`count()`, once a scene's in) how
 * many strokes the frame draws of the scene's splats, kept up to date,
 * with a ? on what they are.
 */
export function statusLine(viewer: SplootViewer, el: HTMLElement) {
  let counting = false;
  viewer.countStrokes = true;
  const text = document.createElement('span');
  const help = helpButton('the count', () => viewer.mode === 'splat'
    ? 'Splats drawn this frame, of all the scene\'s splats.\n\nA Gaussian splat is one soft, coloured blob; a scene is made of hundreds of thousands of them. The rest are off screen or too faint to draw.'
    : 'Sploots drawn this frame, of all the scene\'s splats.\n\nA sploot is a Gaussian splat drawn as a brush stroke: the splat gives the stroke its place, size, angle and colour, and the brush gives its shape and texture.\n\nThe rest are off screen, faded out, thinned, hidden by a rule or merged away.');
  const show = () => {
    if (!counting) return;
    const total = viewer.splatCount;
    const drawn = viewer.strokesDrawn;
    const kind = viewer.mode === 'splat' ? 'splats' : 'sploots';
    text.textContent = drawn === null
      ? `${total.toLocaleString()} splats`
      : `${Math.min(drawn, total).toLocaleString()} / ${total.toLocaleString()} ${kind} `;
    if (text.parentNode !== el) el.replaceChildren(text);
    if (drawn === null) help.remove(); else if (!help.isConnected) el.append(help);
  };
  setInterval(show, 250);
  return {
    message(s: string) {
      counting = false;
      el.textContent = s;
    },
    count() {
      this.message('');
      counting = true;
      show();
    },
  };
}
