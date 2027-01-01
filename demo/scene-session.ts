import type { LoadOptions, OrbitState, SplootViewer } from '../src';
import { applyViewParam, viewParam } from './camera-ui';
import { simplifyOptions, type simplifySettings } from './simplify-ui';
import { openSource, sourceName, type Source } from './open-scene';
import { defaultLook } from './presets';
import { scenePicker, type SceneInfo, type Level } from './scene-picker';
import { decodeLook, merge } from './share';
import type { buildVisualPanel } from './visual-panel';

type Selection = { sample: SceneInfo } | { own: string | File };
type Initial = { up: string | null; lod: number; cam: string | null; shared: boolean };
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
  settings: ReturnType<typeof simplifySettings>;
  scenes: SceneInfo[];
  mesh?: {
    load(src: File | string, options: LoadOptions): Promise<void>;
    frame(camera?: SceneInfo['camera']): void;
  };
  reloadOnFlip?: boolean;
  view?: () => 'first' | 'third';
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
    mesh: !!options.mesh,
    onScene: id => select({ sample: sample(id) }),
    onOpen: own => select({ own }),
  });
  const sample = (id: string) => scenes.find(s => s.id === id) ?? scenes[0];
  const flip = picker.flip;
  let active: Scene | undefined;
  let request: AbortController | undefined;
  let home: (OrbitState & { fov: number }) | undefined;
  let manualDown = true;

  function writeSource(q: URLSearchParams) {
    for (const key of ['scene', 'url', 'up', 'lod']) q.delete(key);
    if (!active) return false;
    const { selection, down, lod } = active;
    if ('sample' in selection) q.set('scene', selection.sample.id);
    else if (typeof selection.own === 'string') q.set('url', selection.own);
    else return false;
    if (!down) q.set('up', 'y');
    else if (active.source.up === 'y') q.set('up', '-y');
    if (lod !== undefined) q.set('lod', String(lod));
    return true;
  }

  function writeView(q: URLSearchParams) {
    const withScene = writeSource(q);
    q.set('cam', viewParam(viewer));
    if (viewer.mode === 'splat') q.set('mode', 'splat');
    else q.delete('mode');
    if (options.view?.() === 'first') q.set('view', 'first');
    else q.delete('view');
    return withScene;
  }

  function resetView() {
    if (home) viewer.controls.set(home);
  }

  async function resolve(selection: Selection, signal: AbortSignal, initial?: Initial): Promise<Scene> {
    const source: Source = 'sample' in selection ? {
      src: selection.sample.url, name: selection.sample.title, camera: selection.sample.camera,
      fov: (selection.sample.fov ?? 50) * Math.PI / 180, up: options.mesh ? 'y' : '-y', background: null,
    } : options.mesh ? { src: selection.own, name: sourceName(selection.own), up: 'y', background: null }
      : await openSource(selection.own, viewer.canvas.clientWidth / Math.max(viewer.canvas.clientHeight, 1), signal);
    signal.throwIfAborted();
    const up = initial?.up === 'y' || initial?.up === '-y' ? initial.up : source.up;
    const down = up ? up === '-y' : manualDown;
    return { source, selection, down, levels: null };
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
    let progressFrame: number | undefined;
    let received = 0, size = 0;
    try {
      const scene = reload ?? await resolve(selection, signal, initial);
      signal.throwIfAborted();
      const { source, down } = scene;
      // A sample's own look is only what the page opens in: picking a scene keeps your settings.
      const look = initial && !initial.shared && sc?.look ? await decodeLook(sc.look) : null;
      signal.throwIfAborted();
      const before = panel.getLook();
      const staged = look ? merge(defaultLook, look.look) : before;
      const load: LoadOptions = {
        simplify: simplifyOptions(staged.simplify), fit: false, up: down ? [0, -1, 0] : [0, 1, 0], signal,
        lod(counts, suggested, environment) {
          const max = viewer.gpuMaxSplats - environment;
          const requested = scene.lod ?? initial?.lod ?? -1;
          scene.lod = counts[requested] <= max ? requested : suggested;
          scene.levels = counts.map((count, i) => ({ count, auto: i === suggested, tooMany: count > max }));
          return scene.lod;
        },
        // A single frame can receive hundreds of chunks. Only format
        // and paint the latest progress for this selection.
        onProgress: options.progress && ((loaded, total) => {
          received = loaded;
          size = total;
          progressFrame ??= requestAnimationFrame(() => {
            progressFrame = undefined;
            if (!signal.aborted) options.progress?.(source.name, received, size);
          });
        }),
      };
      if (options.mesh) await options.mesh.load(source.src, load);
      else await viewer.load(source.src, load);
      signal.throwIfAborted();

      if (reload && active?.down !== down) manualDown = down;
      active = scene;
      if (sc) picker.select(sc.id);
      else picker.own(source.name);
      flip.checked = down;
      picker.setLevels(scene.levels, scene.lod ?? 0, i => select(selection, undefined, { ...scene, lod: i }, false));
      if (look) {
        // Live edits made during preparation also updated the pending viewer request.
        const { simplify } = panel.getLook();
        if (JSON.stringify(before.simplify) !== JSON.stringify(simplify)) staged.simplify = simplify;
        panel.applyShareState({ ...look, look: staged }, true);
      }
      if (fit) {
        if (source.fov) viewer.controls.fov = source.fov;
        if (options.mesh) options.mesh.frame(source.camera);
        else {
          viewer.fit();
          viewer.controls.set({ roll: 0, ...source.camera });
          const depth = viewer.sceneDepth();
          viewer.targetScene(undefined, depth);
          viewer.controls.speed = viewer.suggestedSpeed(depth);
        }
        // Save the fitted starting pose, including any corrected orbit target,
        // before applying a link's camera. Level changes keep the same home.
        home = { ...viewer.controls.state, fov: viewer.controls.fov };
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
      if (progressFrame !== undefined) cancelAnimationFrame(progressFrame);
      if (!signal.aborted) {
        flip.disabled = false;
        panel.sceneLoading(false);
      }
    }
  }

  flip.onchange = () => {
    if (!active) return;
    if (options.reloadOnFlip) {
      void select(active.selection, undefined, { ...active, down: flip.checked });
    } else {
      active.down = manualDown = flip.checked;
      viewer.controls.up = manualDown ? [0, -1, 0] : [0, 1, 0];
      if (options.mesh) options.mesh.frame(active.source.camera);
      else viewer.fit();
    }
  };

  return {
    el: picker.el, resetView, writeSource, writeView,
    get name() { return active?.source.name; },
    open: (own: string | File) => select({ own }),
    initial(params: URLSearchParams, fallback: string, shared: boolean) {
      const url = params.get('url');
      if (url) manualDown = params.get('up') !== 'y';
      const initial = { up: params.get('up'), cam: params.get('cam'), lod: params.has('lod') ? Number(params.get('lod')) : -1, shared };
      return select(url ? { own: url } : { sample: sample(params.get('scene') ?? fallback) }, initial);
    },
  };
}
