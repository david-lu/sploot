// The page's own pieces around the picture, the demo's and monet's: full
// screen, a saved picture, and the status line's count of strokes drawn.
import type { SplootViewer } from '../src';
import { helpButton } from './popup';

/**
 * Full screen (and F): only the picture shows (the page's CSS hides the
 * rest, on html.fullscreen), the exit button and cursor only while the
 * mouse moves (html.idle). Hidden where a browser can't (iPhone Safari).
 */
export function fullscreenButton(btn: HTMLButtonElement) {
  type WebkitDoc = Document & { webkitFullscreenEnabled?: boolean; webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
  type WebkitEl = HTMLElement & { webkitRequestFullscreen?: () => void };
  const doc = document as WebkitDoc;
  const root = document.documentElement as WebkitEl;
  const isFull = () => !!(doc.fullscreenElement ?? doc.webkitFullscreenElement);
  // Not every browser can (iPhone Safari can't): no button there.
  btn.hidden = !(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
  const toggle = () => {
    if (isFull()) (doc.exitFullscreen?.bind(doc) ?? doc.webkitExitFullscreen?.bind(doc))?.();
    else if (root.requestFullscreen) root.requestFullscreen().catch(() => {});
    else root.webkitRequestFullscreen?.();
  };
  // In full screen only the picture shows: the panels and corner links hide (CSS, on
  // html.fullscreen), and the exit button and cursor show only while the mouse moves.
  let idle = 0;
  const wake = () => {
    document.documentElement.classList.remove('idle');
    clearTimeout(idle);
    if (isFull()) idle = window.setTimeout(() => document.documentElement.classList.add('idle'), 2000);
  };
  window.addEventListener('pointermove', wake);
  const show = () => {
    const on = isFull();
    document.documentElement.classList.toggle('fullscreen', on);
    wake();
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? 'Exit full screen (F)' : 'Full screen (F)';
    btn.ariaLabel = on ? 'Exit full screen' : 'Full screen';
  };
  btn.onclick = toggle;
  document.addEventListener('fullscreenchange', show);
  document.addEventListener('webkitfullscreenchange', show);
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (e.code !== 'KeyF' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || btn.hidden) return;
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    e.preventDefault();
    toggle();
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
