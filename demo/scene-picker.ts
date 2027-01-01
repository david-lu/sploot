import type { SplootViewer } from '../src';
import { helpButton } from './popup';

export interface SceneInfo {
  id: string;
  title: string;
  /** Who made it and where it's from. */
  credit: string;
  /** Download size, for scenes loaded in one piece (streamed ones load a level at a time). */
  size?: string;
  url: string;
  camera?: Parameters<SplootViewer['controls']['set']>[0];
  fov?: number;
  /** The look it comes with, as a share link's `look` parameter (see share.ts): set when the page opens on it without a look of the link's, never when it's picked. */
  look?: string;
  /** A picture of it for the list, shipped with the page (painted by sploot: see the demo's scenes). */
  thumb?: string;
}

/** A level of detail to offer: its splat count, and whether it's the default. */
/** A level of detail: its splats, whether it's the default, and whether it's more than the GPU can draw (shown, but not picked). */
export interface Level { count: number; auto: boolean; tooMany?: boolean }

const THUMBS_KEY = 'sploot.thumbs';
const THUMB_W = 192, THUMB_H = 120;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

const meta = (sc: SceneInfo) => (sc.size ? `${sc.credit} · ${sc.size}` : sc.credit);
const fmtCount = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M' : Math.round(n / 1e3) + 'k');

/**
 * The scene picker at the top of the panel: a card with the current scene
 * that opens a list of the sample scenes (each with its thumbnail, painted
 * by sploot, or else a picture of how it last looked here) and a place to open your
 * own; then the scene's levels of detail, as chips.
 */
export function scenePicker(opts: {
  scenes: SceneInfo[];
  mesh?: boolean;
  onScene: (id: string) => void;
  onOpen: (src: string | File) => void;
}) {
  const thumbs: Record<string, string> = (() => {
    try { return JSON.parse(localStorage.getItem(THUMBS_KEY) ?? '{}'); } catch { return {}; }
  })();
  // Its shipped thumbnail first (there from the first visit), else how it
  // last looked here, else its initial; one that won't load falls back to the next.
  const thumb = (id: string | null, title: string) => {
    const box = el('span', { className: 'scene-thumb' });
    const initial = () => box.replaceChildren(el('span', { className: 'scene-initial', textContent: title.trim()[0]?.toUpperCase() ?? '?' }));
    const urls = [opts.scenes.find((s) => s.id === id)?.thumb, id ? thumbs[id] : undefined].filter((u): u is string => !!u);
    const next = () => {
      const url = urls.shift();
      if (!url) return initial();
      const img = el('img', { src: url, alt: '', loading: 'lazy', decoding: 'async' });
      img.onerror = next;
      box.replaceChildren(img);
    };
    next();
    return box;
  };

  // --- The current scene.
  const cardThumb = el('span');
  const cardTitle = el('span', { className: 'scene-title' });
  const cardMeta = el('span', { className: 'scene-meta' });
  const card = el('button', { type: 'button', className: 'scene-card', ariaExpanded: 'false', ariaHasPopup: 'true', title: 'Choose a scene, or open your own' },
    cardThumb, el('span', { className: 'scene-text' }, cardTitle, cardMeta), el('span', { className: 'scene-chevron', ariaHidden: 'true' }));

  // --- The list.
  const items = new Map<string, HTMLButtonElement>();
  const list = el('div', { className: 'scene-list', role: 'listbox', ariaLabel: 'Scenes' });
  for (const sc of opts.scenes) {
    const b = el('button', { type: 'button', className: 'scene-item', role: 'option' },
      thumb(sc.id, sc.title),
      el('span', { className: 'scene-text' },
        el('span', { className: 'scene-title', textContent: sc.title }),
        el('span', { className: 'scene-meta', textContent: meta(sc) })));
    b.onclick = () => {
      close();
      opts.onScene(sc.id);
    };
    items.set(sc.id, b);
    list.append(b);
  }

  // --- Your own.
  const fileInput = el('input', { type: 'file', accept: opts.mesh ? '.glb,.gltf,.obj' : '.ply,.splat,.spz,.json' });
  fileInput.onchange = () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    close();
    opts.onOpen(f);
    fileInput.value = '';
  };
  const urlInput = el('input', { type: 'url', placeholder: '…or paste a URL', title: 'A .ply, .splat or .spz file, a SuperSplat meta.json / lod-meta.json, or a link to a scene on SuperSplat, Polycam, Hugging Face or GitHub', className: 'scene-url' });
  const urlHelp = helpButton('a URL opens', el('div', {},
    el('p', { textContent: 'A link to a .ply, .splat or .spz file, or a SuperSplat meta.json / lod-meta.json, from any site that lets other pages read it. Or a link to a scene on:' }),
    el('ul', {},
      el('li', { textContent: 'SuperSplat: superspl.at/scene/…, opened where its own viewer starts' }),
      el('li', { textContent: 'Polycam: poly.cam/capture/… (Gaussian splat captures)' }),
      el('li', { textContent: 'Hugging Face: a file’s page, …/blob/main/scene.ply' }),
      el('li', { textContent: 'GitHub: a file’s page, github.com/…/blob/main/scene.spz (Git LFS too)' })),
    el('p', { textContent: 'StorySplat and SplatMart don’t let other sites read their scenes, so their links can’t open here. A file you’ve downloaded opens with the button above, or by dropping it on the page.' })));
  if (opts.mesh) urlInput.title = 'A direct GLB, glTF or OBJ URL that permits cross-origin requests';
  const urlForm = el('form', { className: 'scene-urlform' }, urlInput, el('button', { type: 'submit', className: 'small-button', textContent: 'Load' }),
    opts.mesh ? helpButton('a mesh URL opens', el('p', { textContent: urlInput.title })) : urlHelp);
  urlForm.onsubmit = (e) => {
    e.preventDefault();
    const u = urlInput.value.trim();
    if (!u) return;
    close();
    opts.onOpen(u);
  };
  const flip = el('input', { type: 'checkbox' });
  const own = el('div', { className: 'scene-own' },
    el('div', { className: 'scene-own-head', textContent: 'Your own' }),
    el('label', { className: 'file' }, opts.mesh ? 'Open a GLB, glTF or OBJ file' : 'Open a .ply, .splat or .spz file', fileInput),
    urlForm,
    el('label', { className: 'check', title: opts.mesh ? '' : 'Captures from the reference 3DGS trainer and COLMAP are usually upside down otherwise' },
      flip, opts.mesh ? 'Model is Y-down' : 'Scene is Y-down (3DGS / COLMAP)'),
    el('p', { className: 'tip', textContent: opts.mesh ? 'Drop a self-contained model onto the picture. OBJ uses geometry and vertex colours.' : 'You can also drop a file onto the picture.' }));
  const pop = el('div', { className: 'scene-pop', hidden: true }, list, own);

  // --- Levels of detail.
  const levels = el('div', { className: 'lod-chips', role: 'radiogroup', ariaLabel: 'Level of detail' });
  const lodRow = el('div', { className: 'lod-row', hidden: true, title: 'Streamed scenes come in several levels of detail; finer ones have more, smaller splats and are slower' },
    el('span', { className: 'lod-label', textContent: 'Detail' }), levels);

  const root = el('div', { className: 'scene-picker' }, card, pop, lodRow);

  function open() {
    pop.hidden = false;
    card.ariaExpanded = 'true';
    root.classList.add('open');
    (list.querySelector<HTMLElement>('[aria-selected=true]') ?? list.querySelector<HTMLElement>('button'))?.focus();
  }
  function close() {
    pop.hidden = true;
    card.ariaExpanded = 'false';
    root.classList.remove('open');
  }
  card.onclick = () => (pop.hidden ? open() : close());
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) {
      close();
      card.focus();
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && list.contains(document.activeElement)) {
      const all = [...items.values()];
      const i = all.indexOf(document.activeElement as HTMLButtonElement);
      all[(i + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length].focus();
      e.preventDefault();
    }
  });
  document.addEventListener('pointerdown', (e) => {
    const t = e.target as Element;
    if (!pop.hidden && !root.contains(t) && !t.closest?.('.popup')) close();  // a help popup over it keeps it open
  });

  let current: string | null = null;
  function showCard(id: string | null, title: string, meta: string) {
    current = id;
    cardThumb.replaceChildren(thumb(id, title));
    cardTitle.textContent = title;
    cardMeta.textContent = meta;
    for (const [k, b] of items) b.ariaSelected = String(k === id);
  }

  return {
    el: root,
    flip,
    /** Show a sample scene as the current one. */
    select(id: string) {
      const sc = opts.scenes.find((s) => s.id === id);
      if (sc) showCard(sc.id, sc.title, meta(sc));
    },
    /** Show a file or URL of the user's own as the current scene. */
    own(name: string) {
      showCard(null, name, 'Your own');
    },
    /** The current scene's levels of detail (none: hide the row); `onPick` gets a level's index. */
    setLevels(list: Level[] | null, selected: number, onPick: (i: number) => void) {
      lodRow.hidden = !list;
      if (!list) return;
      const chips = list.map((l, i) => {
        const b = el('button', {
          type: 'button', className: `lod-chip${l.auto ? ' auto' : ''}${l.count > 3e6 ? ' slow' : ''}`,
          textContent: fmtCount(l.count),
          title: `${l.count.toLocaleString()} splats${l.auto ? ' (default)' : ''}${l.tooMany ? ': more than this GPU can draw' : l.count > 3e6 ? ': slow' : ''}`,
          disabled: !!l.tooMany,
        });
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', String(i === selected));
        b.onclick = () => {
          onPick(i);
        };
        return b;
      });
      levels.replaceChildren(...chips);
    },
    /** Keep a small picture of a sample scene for the list (from a full-size data URL), for one with no thumbnail of its own. */
    async saveThumb(id: string, dataUrl: string, signal: AbortSignal) {
      if (signal.aborted) return;
      if (opts.scenes.find((s) => s.id === id)?.thumb) return;
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      if (signal.aborted) return;
      const c = document.createElement('canvas');
      c.width = THUMB_W;
      c.height = THUMB_H;
      // Cover: crop the middle of the picture to the thumbnail's shape.
      const s = Math.max(THUMB_W / img.width, THUMB_H / img.height);
      const w = THUMB_W / s, h = THUMB_H / s;
      c.getContext('2d')!.drawImage(img, (img.width - w) / 2, (img.height - h) / 2, w, h, 0, 0, THUMB_W, THUMB_H);
      thumbs[id] = c.toDataURL('image/jpeg', 0.75);
      try { localStorage.setItem(THUMBS_KEY, JSON.stringify(thumbs)); } catch { /* full or private mode */ }
      const item = items.get(id);
      item?.firstElementChild?.replaceWith(thumb(id, ''));
      if (current === id) cardThumb.replaceChildren(thumb(id, ''));
    },
  };
}
