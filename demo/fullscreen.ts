/** Request pointer lock during the original gesture. Return a cleanup for
 * fullscreen exit or failure if the lock belongs only to fullscreen. */
type BeforeEnter = () => void | (() => void);

/** Fullscreen for the demo, Monet and Soar. Each page lays out its own controls on html.fullscreen. */
export function fullscreenButton(btn: HTMLButtonElement, shortcut: 'F' | 'Tab' = 'F', beforeEnter?: BeforeEnter) {
  type WebkitDoc = Document & { webkitFullscreenEnabled?: boolean; webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
  type WebkitEl = HTMLElement & { webkitRequestFullscreen?: () => void };
  const doc = document as WebkitDoc;
  const root = document.documentElement as WebkitEl;
  const isFull = () => !!(doc.fullscreenElement ?? doc.webkitFullscreenElement);
  btn.hidden = !(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
  if (btn.hidden) return;

  let release: ReturnType<BeforeEnter>;
  const leave = () => {
    release?.();
    release = undefined;
  };
  const toggle = async (enter = beforeEnter) => {
    try {
      if (isFull()) {
        if (doc.exitFullscreen) await doc.exitFullscreen();
        else doc.webkitExitFullscreen?.();
      } else {
        // Fullscreen consumes the user gesture. Request pointer lock first if the page needs it.
        release = enter?.();
        if (root.requestFullscreen) await root.requestFullscreen();
        else root.webkitRequestFullscreen?.();
      }
    } catch {
      if (!isFull()) leave();
    }
  };

  let idle = 0;
  const wake = () => {
    root.classList.remove('idle');
    clearTimeout(idle);
    if (isFull()) idle = window.setTimeout(() => root.classList.add('idle'), 2000);
  };
  const show = () => {
    const on = isFull();
    if (!on) leave();
    root.classList.toggle('fullscreen', on);
    wake();
    btn.setAttribute('aria-pressed', String(on));
    btn.ariaLabel = on ? 'Exit full screen' : 'Full screen';
    btn.title = `${btn.ariaLabel} (${shortcut})`;
  };
  btn.setAttribute('aria-keyshortcuts', shortcut);
  btn.onclick = () => toggle();
  window.addEventListener('pointermove', wake);
  document.addEventListener('fullscreenchange', show);
  document.addEventListener('webkitfullscreenchange', show);
  document.addEventListener('fullscreenerror', leave);
  document.addEventListener('webkitfullscreenerror', leave);
  show();

  const code = shortcut === 'Tab' ? 'Tab' : 'KeyF';
  window.addEventListener('keydown', (e) => {
    if (e.code !== code || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || btn.hidden) return;
    if (shortcut === 'Tab' && (e.shiftKey || e.target === btn)) return;
    const t = e.target as HTMLElement;
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    e.preventDefault();
    if (!e.repeat) void toggle();
  });
  return toggle;
}
