import type { SplootViewer } from '../src';
import { applyViewParam } from './camera-ui';
import { processingOptions, type cleanupSettings } from './cleanup-ui';
import { defaultLevel, levelCounts, openSource, sourceName, type Source } from './open-scene';
import { defaultLook } from './presets';
import { scenePicker, type SceneInfo, type Level } from './scene-picker';
import { decodeLook, merge } from './share';
import type { buildVisualPanel } from './visual-panel';

type Selection = { sample: SceneInfo } | { own: string | File };
type Initial = { lod: number; cam: string | null; shared: boolean };
type Scene = {
  selection: Selection;
  source: Source;
  down: boolean;
  levels: Level[] | null;
  lod?: number;
};

interface Options {
  viewer: SplootViewer;
  panel: ReturnType<typeof buildVisualPanel>;
  settings: ReturnType<typeof cleanupSettings>;
  scenes: SceneInfo[];
  reloadOnFlip?: boolean;
  start(name: string): void;
  progress?(name: string, loaded: number, total: number): void;
  ready(): void;
  failed(name: string, message: string): void;
}

/** One request owns the selection from link resolution through the last
 * thumbnail write. The card, home view and share links describe the scene
 * that actually committed, even while another selection is being prepared. */
export function sceneSession(options: Options) {
  const { viewer, panel, settings, scenes } = options;
  const picker = scenePicker({
    scenes,
    onScene: id => select({ sample: sample(id) }),
    onOpen: own => select({ own }),
  });
  const sample = (id: string) => scenes.find(s => s.id === id) ?? scenes[0];
  const flip = picker.flip;
  let active: Scene | undefined;
  let request: AbortController | undefined;
  let homeFov = viewer.controls.fov;
  let manualDown = true;

  function writeSource(q: URLSearchParams) {
    for (const key of ['scene', 'url', 'up', 'lod']) q.delete(key);
    if (!active) return false;
    const { selection, down, lod } = active;
    if ('sample' in selection) q.set('scene', selection.sample.id);
    else if (typeof selection.own === 'string') {
      q.set('url', selection.own);
      if (!down) q.set('up', 'y');
    } else return false;
    if (lod !== undefined) q.set('lod', String(lod));
    return true;
  }

  function resetView() {
    viewer.controls.set({ fov: homeFov, roll: 0 });
    if (active?.source.camera) viewer.controls.set(active.source.camera);
    else viewer.fit();
  }

  async function resolve(selection: Selection, signal: AbortSignal, initial?: Initial): Promise<Scene> {
    const source: Source = 'sample' in selection ? {
      src: selection.sample.url, name: selection.sample.title, camera: selection.sample.camera,
      fov: (selection.sample.fov ?? 50) * Math.PI / 180, up: '-y', background: null,
    } : await openSource(selection.own, viewer.canvas.clientWidth / Math.max(viewer.canvas.clientHeight, 1), signal);
    signal.throwIfAborted();
    const down = source.up ? source.up === '-y' : manualDown;
    const counts = typeof source.src === 'string' ? await levelCounts(source.src, signal) : null;
    const scene: Scene = { source, selection, down, levels: null };
    if (counts?.length) {
      const max = viewer.gpuMaxSplats;
      const auto = defaultLevel(counts, max);
      const lod = initial?.lod ?? -1;
      scene.lod = counts[lod] <= max ? lod : auto;
      scene.levels = counts.map((count, i) => ({ count, auto: i === auto, tooMany: count > max }));
    }
    return scene;
  }

  async function select(selection: Selection, initial?: Initial, reload?: Scene, fit = true) {
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    const sc = 'sample' in selection ? selection.sample : undefined;
    const name = reload?.source.name ?? ('sample' in selection ? selection.sample.title : sourceName(selection.own));
    panel.sceneLoading(!reload);
    flip.disabled = true;
    options.start(name);
    try {
      const scene = reload ?? await resolve(selection, signal, initial);
      signal.throwIfAborted();
      const { source, down, lod, levels } = scene;
      const look = !reload && sc?.look && !initial?.shared ? await decodeLook(sc.look) : null;
      signal.throwIfAborted();
      const before = panel.getLook();
      const staged = look ? merge(defaultLook, look.look) : before;
      const processing = processingOptions(staged);
      await viewer.load(source.src, {
        ...processing, lod, fit: false, up: down ? [0, -1, 0] : [0, 1, 0], signal,
        onProgress: (loaded, total) => {
          if (!signal.aborted) options.progress?.(source.name, loaded, total);
        },
      });
      signal.throwIfAborted();

      active = scene;
      if (sc) picker.select(sc.id);
      else picker.own(source.name);
      flip.checked = down;
      picker.setLevels(levels, lod ?? 0, i => select(selection, undefined, { ...scene, lod: i }, false));
      if (look) {
        // Live edits made during preparation also updated the pending viewer request.
        const current = panel.getLook();
        for (const key of ['cleanup', 'simplify'] as const) {
          if (JSON.stringify(before[key]) !== JSON.stringify(current[key])) Object.assign(staged, { [key]: current[key] });
        }
        panel.applyShareState({ ...look, look: staged }, true);
      }
      if (fit) {
        if (source.fov) viewer.controls.fov = source.fov;
        homeFov = viewer.controls.fov;
        viewer.fit();
        viewer.controls.set({ ...source.camera, roll: 0 });
        viewer.targetScene();
        viewer.controls.speed = viewer.suggestedSpeed();
      }
      const cam = initial?.cam;
      if (cam) applyViewParam(viewer, cam);
      settings.showStats();
      const key = sc?.id ?? (typeof source.src === 'string' ? source.src : `file:${source.src.name}`);
      panel.applySceneSky(key, source.background);
      options.ready();
      if (sc && !sc.thumb) {
        setTimeout(async () => {
          if (signal.aborted) return;
          try { await picker.saveThumb(sc.id, await viewer.snapshot('image/jpeg'), signal); }
          catch (error) { if (!signal.aborted) console.warn('Could not save scene preview', error); }
        }, 1500);
      }
    } catch (error) {
      if (!signal.aborted) {
        flip.checked = active?.down ?? manualDown;
        options.failed(name, error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (!signal.aborted) {
        flip.disabled = false;
        panel.sceneLoading(false);
      }
    }
  }

  flip.onchange = () => {
    if (!active) return;
    manualDown = flip.checked;
    if (options.reloadOnFlip) {
      void select(active.selection, undefined, { ...active, down: manualDown });
    } else {
      active.down = manualDown;
      viewer.controls.up = manualDown ? [0, -1, 0] : [0, 1, 0];
      viewer.fit();
    }
  };

  return {
    el: picker.el, resetView, writeSource,
    get name() { return active?.source.name; },
    get shareable() { return !!active && ('sample' in active.selection || typeof active.selection.own === 'string'); },
    open: (own: string | File) => select({ own }),
    initial(params: URLSearchParams, fallback: string, shared: boolean) {
      const url = params.get('url');
      if (url) manualDown = params.get('up') !== 'y';
      const initial = { cam: params.get('cam'), lod: params.has('lod') ? Number(params.get('lod')) : -1, shared };
      return select(url ? { own: url } : { sample: sample(params.get('scene') ?? fallback) }, initial);
    },
  };
}
