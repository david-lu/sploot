/**
 * The monet game: walk (and run, and jump) a character through a painted
 * scene, from behind it or through its eyes.
 */
import { MonetViewer, defaultShadow, type CameraView, type LoadPart, type MoveKind, type ShadowStyle } from './viewer';
import { CAST_SHADOW_BLENDS, type CastShadowBlend, type ColorEffect } from 'sploot';
import { buildVisualPanel, dockPanel, el, frameRate, isSkyFile, openSections, rememberOpen, startPreset } from '../../demo/visual-panel';
import { scenePicker } from '../../demo/scene-picker';
import { sampleScenes } from '../../demo/scenes';
import { defaultLevel, levelCounts, openSource, sourceName, type Source } from '../../demo/open-scene';
import { cleanupSettings } from '../../demo/cleanup-ui';
import { fullscreenButton, screenshotButton, statusLine } from '../../demo/stage-buttons';
import { stackPanels } from './panel-stack';
import { percent, scrubNumber } from '../../demo/scrub-number';
import { checksIntoTitles, withHelpButton } from '../../demo/popup';
import { buildEffectsUI } from '../../demo/effects-ui';
import { BRUSHES, type Brush } from './strokes';
import { defaultPaint, defaultSideLights, LIGHT_NAMES, type PaintTexture, type SideLights } from './skinned';
import { LIGHT_BLENDS, LIGHT_BLEND_NAMES, type LightBlend } from './sidelight';
import { dynamicsKnobs } from './dynamics';
import { defaultSplatStyle, splatStyle, type FillSplats, type OutlineSplats, type PseudoSplatStyle, type SplatKnobs } from './splats';
import { USER, presetLook } from '../../demo/presets';
import { decodeLook, encodeLook } from '../../demo/share';
import { applyViewParam, buildCameraUI, viewParam } from '../../demo/camera-ui';
import { linked, openLink, shareState as monetShareState } from './share';

// The sploot demo's sample scenes (all Y-down), with its thumbnails (served
// beside monet on the site, and by the dev server: see vite.config.ts); and
// any scene of your own, as in the demo (see openOwn).
const scenes = sampleScenes('/thumbs/');

const params = new URLSearchParams(location.search);
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// A share link (see share.ts): its settings read first (they're compressed,
// so read in a moment), as everything below starts from them; its view once
// the scene's loaded. They're yours from then on (saved as you change them),
// so they leave the address bar: a reload keeps your changes.
const lookParam = params.get('look');
const shared = lookParam ? await decodeLook(lookParam) : null;
if (lookParam && !shared) console.warn('monet: couldn\'t read the settings in this link');
openLink(shared);
let camParam = params.get('cam');
{
  const u = new URL(location.href);
  for (const k of ['look', 'cam', 'mode']) u.searchParams.delete(k);
  history.replaceState(null, '', u);
}

// The starting preset: ?style=, a built-in preset's name or one of yours (user:name).
const start = startPreset(params.get('style'));
const viewer = new MonetViewer({
  container: $('stage'),
  brush: start.brush,
  view: params.get('view') === 'first' ? 'first' : 'third',
});
(window as unknown as { viewer: MonetViewer }).viewer = viewer;
// The physics and the camera: on or off, the collision shown and how it's
// built, the boom's length, and her hair and cloth's swing (a link's; not
// saved between visits). How fast she walks and runs is her moves' own pace.
const physicsLink = linked('physics', {
  on: true, showCollision: false, collision: viewer.collisionSettings, boom: viewer.boom, walls: true, swing: dynamicsKnobs,
}, () => ({
  on: viewer.physics.enabled, showCollision: viewer.showCollision, collision: viewer.collisionSettings, boom: viewer.boom, walls: viewer.wallCollision, swing: dynamicsKnobs,
}));
if (physicsLink) {
  viewer.setCollision(physicsLink.collision);
  viewer.boom = Math.min(Math.max(physicsLink.boom, viewer.boomMin), viewer.boomMax);
  Object.assign(dynamicsKnobs, structuredClone(physicsLink.swing));
  viewer.showCollision = physicsLink.showCollision;
  viewer.wallCollision = physicsLink.walls;
}
viewer.setPhysics(physicsLink?.on ?? true);
// The character: a rigged glTF model, ?model=/path/to/model.glb, or else
// the one picked in the panel (CHARACTERS), Emma at first, from
// public/characters (in the repository, licensed from their owners).
// (`cloth: false`: its cloth is carried as skinned, not swung; only its hair
// swings. `drop`: boxes, in the model's own space, whose pieces are taken off
// it, see dropPieces: the assistant's bag, and the wrist computer both wear.)
const CHARACTERS: { key: string; label: string; url: string; title: string; cloth?: boolean; drop?: number[][] }[] = [
  { key: 'emma', label: 'Ema', url: `${import.meta.env.BASE_URL}characters/emma.glb`, title: 'Emma, the detective', cloth: false },
  { key: 'emma-trench', label: 'Ema (trench coat)', url: `${import.meta.env.BASE_URL}characters/emma-trench.glb`, title: 'Emma with a bob, in a trench coat to above the knee, belted in at the waist and open, over a turtleneck and baggy dark jeans, black gloves and Lass\'s shoes' },
  { key: 'lass', label: 'Lass', url: `${import.meta.env.BASE_URL}characters/lass.glb`, title: 'A lass, in a sailor top and skirt' },
  { key: 'nessa', label: 'Nessa', url: `${import.meta.env.BASE_URL}characters/nessa.glb`, title: 'Nessa, in her gym uniform' },
  { key: 'nessa-dress', label: 'Nessa (pinafore)', url: `${import.meta.env.BASE_URL}characters/nessa-dress.glb`, title: 'Nessa in a brown check pinafore over a white blouse with a big bow at the neck, a black boater on wavy shoulder-length hair' },
  { key: 'nessa-glider', label: 'Nessa (glider)', url: `${import.meta.env.BASE_URL}characters/nessa-glider.glb`, title: 'Nessa as Soar\'s glider: a choppy jaw-length crop with a fringe, a rust crop top, ochre shorts and an indigo sash, leather forearm guards, cloth wound round her shins' },
  { key: 'sonia', label: 'Sonia', url: `${import.meta.env.BASE_URL}characters/sonia.glb`, title: 'Sonia, in her professor\'s coat', drop: [[-1.4, 3.08, -0.17, -1.1, 3.37, 0.12]] },
  { key: 'sonia-assistant', label: 'Sonia (assistant)', url: `${import.meta.env.BASE_URL}characters/sonia-assistant.glb`, title: 'Sonia, as the professor\'s assistant', drop: [[-0.62, 1.76, -0.18, 0.18, 3.4, 0.37], [-1.4, 3.08, -0.17, -1.1, 3.37, 0.12]] },
  { key: 'bea', label: 'Bea', url: `${import.meta.env.BASE_URL}characters/bea.glb`, title: 'Bea, in her gym uniform' },
  { key: 'tommy', label: 'Tommy', url: `${import.meta.env.BASE_URL}characters/tommy.glb`, title: 'Tommy Vercetti, from Grand Theft Auto: Vice City, rigged to monet\'s skeleton', cloth: false },
];
const CHARACTER_KEY = 'monet.who';
const savedWho = (() => { try { return localStorage.getItem(CHARACTER_KEY); } catch { return null; } })();
const linkedWho = linked('who', CHARACTERS[0].key, (): unknown => who.key);
let who = CHARACTERS.find((c) => c.key === (linkedWho ?? savedWho)) ?? CHARACTERS[0];
if (linkedWho) { try { localStorage.setItem(CHARACTER_KEY, who.key); } catch { /* private mode */ } }
/** Who's being put on (for the loading card). */
let characterName = '';
const loadCharacter = (url: string, c?: { label?: string; cloth?: boolean; drop?: number[][] }) => {
  characterName = c?.label ?? url.split('/').pop() ?? url;
  viewer.loadCharacter(url, { cloth: c?.cloth, drop: c?.drop }).catch((e) => console.error(`monet: couldn't load ${url}:`, e));
};
loadCharacter(params.get('model') ?? who.url, params.get('model') ? undefined : who);

// --- The dock at the right: its panels stacked (see panel-stack.ts). The
// style: the sploot demo's panel of visual settings (see demo/visual-panel.ts),
// the same sections doing the same; and the character's own.
// Cleanup and simplify as scenes load, as in the demo; after they change the
// splats, the panel's rule shares follow (and the collision's built again).
const settings = cleanupSettings(viewer, params, () => panel.refresh());
let cleanup!: ReturnType<typeof settings.build>;
const panel = buildVisualPanel({
  viewer,
  controls: $('controls'),
  modeButtons: [...document.querySelectorAll<HTMLButtonElement>('#mode button')],
  fps: frameRate(viewer, $('stage'), () => [{ name: 'character (animation, bones)', ms: viewer.characterMs }]),
  preset: start.value,
  params,
  // The demo's Cleanup & simplify, between Background and Rendering (see cleanup-ui.ts).
  afterBackground: (section) => { cleanup = settings.build(section('Cleanup & simplify', false, false)); },
  look: { get: () => cleanup.get(), set: (l) => cleanup.set(l) },
  onSplatsChanged: () => settings.drawStats(),
  // A settings file (Export settings) carries hers and the physics' too, as a
  // link does. They're read as the page starts, so a file that changes them
  // opens this scene and view again with its settings, as its link would.
  settings: {
    get: () => ({ camera: cameraUI.getSettings(), monet: monetShareState() }),
    apply: (st) => {
      cameraUI.applySettings(st.camera);
      const mine = st.monet && typeof st.monet === 'object' ? st.monet : {};
      if (JSON.stringify(mine) === JSON.stringify(monetShareState())) return;
      void (async () => {
        const u = new URL(await shareLink());
        u.searchParams.set('look', await encodeLook({ ...panel.shareState(), monet: mine as Record<string, never> }));
        location.assign(u.href);
      })();
    },
  },
});
panel.section('Stats', false, false).append(settings.stats);
if (start.value.startsWith(USER)) panel.setLook(presetLook(start.value));
if (shared) panel.applyShareState(shared);
if (params.get('mode') === 'splat') ($('mode').querySelector('[data-mode=splat]') as HTMLButtonElement | null)?.click();
characterPanel($('character-controls'));
dockPanel($('collapse'), $('panel-resize'));
stackPanels($('stack'));

// --- The character's panel: its moves, and its look: how it's shaded, its
// paint, pseudo-splats, pencil lines and textures (remembered between visits).
function characterPanel(container: HTMLElement) {
  const KEY = 'monet.character';
  const layer = viewer.character.layer;
  // The paint's two textures' knobs, as the panel has them (see below).
  type PaintKnobs = Omit<PaintTexture, 'dabs'> & { size: number };
  const paintDefaults = defaultPaint.map(({ dabs, ...p }) => ({ ...p, size: 48 / dabs })) as PaintKnobs[];
  // Her look from what was saved (or a link's): new settings take their
  // defaults, ones an older version saved are moved or dropped.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const make = (saved: any) => {
    // (Saved before the lines were strokes, its threshold meant something else.)
    if (saved.gap !== undefined && saved.brush === undefined) delete saved.gap;
    // (Saved before the texture wobble was on by default: the new default.)
    if ((saved.v ?? 1) < 2) { delete saved.wobbleTextures; delete saved.textureWobble; saved.v = 2; }
    // (Saved before her side lights and pseudo-splats were off by default: the new defaults.)
    if (saved.v < 3) { delete saved.sideOn; if (saved.splat) { delete saved.splat.on; delete saved.splat.fill?.on; delete saved.splat.outline?.on; } saved.v = 3; }
    const look = {
      v: 3, shading: layer.shading, textures: layer.textures, lines: true,
      lineWidth: layer.outline.width, darken: layer.outline.darken, gap: layer.outline.gap, crease: layer.outline.crease, folds: layer.outline.folds, outer: layer.outline.outer, rough: layer.rough, ragged: layer.ragged, raggedLines: layer.raggedLines, edgeWobble: layer.edge.amount, edgeWaves: layer.edge.waves, wobbleTextures: layer.wobble.textures, textureWobble: layer.wobble.amount,
      brush: layer.outline.brush, wobble: layer.outline.wobble, wave: layer.outline.wave,
      ...layer.colors,
      effects: [] as ColorEffect[],
      sideOn: layer.sideLight.on, sideSource: layer.sideLight.source, sideSpread: layer.sideLight.spread, sideReach: layer.sideLight.reach,
      ...saved,
    };
    // Her three lights' own settings (saved together; new ones take their
    // defaults; a blend that isn't one of them, Lighten). (Saved before there
    // were three: those knobs are dropped.)
    const lights: SideLights['lights'] = structuredClone(layer.sideLight.lights);
    for (const name of LIGHT_NAMES) {
      const l = Object.assign(lights[name], saved.lights?.[name] ?? {});
      if (!(LIGHT_BLENDS as readonly string[]).includes(l.blend)) l.blend = 'lighten';
    }
    for (const k of ['sideStrength', 'sideOverhead', 'sideOverheadStrength'] as const) delete (look as Record<string, unknown>)[k];
    Object.assign(look, { lights });
    // The paint's two textures, the second overlaid on the first, each with
    // its own knobs (saved together; new knobs take their defaults). Its size
    // is a share of 48 dabs across the figure. (Saved before there were two:
    // that one's the first, and the second takes its defaults.)
    const savedPaints = (saved.paints as Partial<PaintKnobs>[] | undefined)
      ?? [{ ...(saved.dab ?? {}), ...(saved.paint !== undefined ? { amount: saved.paint } : {}), ...(saved.textureSize !== undefined ? { size: saved.textureSize } : {}) }];
    const paints: PaintKnobs[] = paintDefaults.map((d, i) => ({ ...d, ...(savedPaints[i] ?? {}) }));
    for (const k of ['paint', 'textureSize', 'dab'] as const) delete (look as Record<string, unknown>)[k];
    Object.assign(look, { paints });
    // The pseudo-splats' settings, the fill's and the outline's (saved together;
    // new ones take their defaults, ones an older version saved are dropped).
    const splat: PseudoSplatStyle = splatStyle(saved.splat);
    Object.assign(look, { splat });
    return look as typeof look & { lights: SideLights['lights']; paints: PaintKnobs[]; splat: PseudoSplatStyle };
  };
  // Its defaults (built from nothing, before apply sets the layer), for a
  // link to carry only what's changed; then as a link has it, or as saved.
  const base = make({});
  const fromLink = linked('character', base, () => look);
  const look = make(fromLink ?? (() => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; } })());
  const { lights, paints, splat }: { lights: SideLights['lights']; paints: PaintKnobs[]; splat: PseudoSplatStyle } = look;
  const apply = () => {
    layer.shading = look.shading;
    layer.textures = look.textures;
    layer.outline.width = look.lines ? look.lineWidth : 0;
    layer.outline.darken = look.darken;
    layer.outline.gap = look.gap;
    layer.outline.crease = look.crease;
    layer.outline.folds = look.folds;
    layer.sideLight = { on: look.sideOn, source: look.sideSource === 'scene' ? 'scene' : 'picture', spread: look.sideSpread, reach: look.sideReach, lights: structuredClone(lights) };
    layer.outline.outer = look.outer;
    layer.outline.brush = (BRUSHES as readonly string[]).includes(look.brush) ? look.brush : 'pencil';
    layer.outline.wobble = look.wobble;
    layer.outline.wave = look.wave;
    layer.colors = { diffuse: look.diffuse, shadow: look.shadow, specular: look.specular, shine: look.shine, lightStrength: look.lightStrength, shadowStrength: look.shadowStrength };
    layer.rough = look.rough;
    layer.ragged = look.ragged;
    layer.raggedLines = look.raggedLines;
    layer.edge = { amount: look.edgeWobble, waves: look.edgeWaves };
    // (Each texture's dabs: 48 across the figure at 100%.)
    paints.forEach(({ size, ...p }, i) => Object.assign(layer.paint[i], p, { dabs: 48 / Math.max(size, 0.05) }));
    layer.wobble.textures = look.wobbleTextures;
    layer.wobble.amount = look.textureWobble;
    layer.pseudoSplat = { ...splat, fill: { ...splat.fill }, outline: { ...splat.outline } };
    try { localStorage.setItem(KEY, JSON.stringify(look)); } catch { /* private mode */ }
    viewer.layerChanged();
  };
  apply();

  const shadings: [typeof look.shading, string, string][] = [
    ['painted', 'Painted', 'Toon bands, painted over in dabs that sit among the strokes'],
    ['toon', 'Toon', 'Toon bands of light and shadow, plain'],
    ['smooth', 'Smooth', 'Plain diffuse light, no bands or paint'],
  ];
  const buttons = shadings.map(([v, label, title]) => {
    const b = el('button', { type: 'button', textContent: label, title });
    b.setAttribute('role', 'radio');
    b.onclick = () => { look.shading = v; sync(); apply(); };
    return b;
  });
  const linesOn = el('input', { type: 'checkbox', checked: look.lines });
  linesOn.onchange = () => { look.lines = linesOn.checked; sync(); apply(); };
  // Her three lights, left, right and overhead, each coloured by what's seen that way (see sidelight.ts).
  const sideOn = el('input', { type: 'checkbox', checked: look.sideOn });
  sideOn.onchange = () => { look.sideOn = sideOn.checked; sync(); apply(); };
  const sideSource = el('select', { title: 'Where each light\'s colour is found' });
  for (const [v, name] of [['picture', 'Picture'], ['scene', 'Scene (3D)']]) sideSource.append(el('option', { value: v, textContent: name }));
  sideSource.value = look.sideSource;
  sideSource.onchange = () => { look.sideSource = sideSource.value as 'picture' | 'scene'; sync(); apply(); };
  const sideSpread = scrubNumber({ value: look.sideSpread, min: 0.25, max: 3, step: 0.05, reset: 1, label: 'Light spread', format: (v) => `${v.toFixed(2)}×`,
    onChange: (v) => { look.sideSpread = v; apply(); } });
  const sideReach = scrubNumber({ value: look.sideReach, min: 0.5, max: 6, step: 0.25, reset: 2, label: 'Light reach', format: (v) => `${v.toFixed(2)}×`,
    onChange: (v) => { look.sideReach = v; apply(); } });
  const sideSpreadRow = withHelpButton(el('div', { className: 'row', title: 'Picture: how wide a patch beside her (or above her) is averaged (a Gaussian a quarter of her height on the picture, times this): wider takes in more of what\'s round her' },
    el('label', { textContent: 'Spread' }), sideSpread.el));
  const sideReachRow = withHelpButton(el('div', { className: 'row', title: 'Scene: how far out the scene\'s splats are looked through, times her height: further takes in more of what\'s round her' },
    el('label', { textContent: 'Reach' }), sideReach.el));
  const sideRows = [
    withHelpButton(el('div', { className: 'row wide', title: 'Where each light\'s colour is found. Picture: the picture beside her (or above her), as it\'s shown, Gaussian-weighted. Scene (3D): the scene\'s splats round her in 3D, rays marched through them, whether they\'re on the picture or not' },
      el('label', { textContent: 'Source' }), sideSource)),
    sideSpreadRow,
    sideReachRow,
  ];
  // Each light: on, its blend, how bright and how opaque.
  const lightDefaults = defaultSideLights().lights;
  const lightWhere = { left: 'her left (as the camera faces)', right: 'her right (as the camera faces)', overhead: 'above her' };
  const lightBlocks = LIGHT_NAMES.map((name) => {
    const l = lights[name], d = lightDefaults[name];
    const on = el('input', { type: 'checkbox', checked: l.on });
    on.onchange = () => { l.on = on.checked; sync(); apply(); };
    const blend = el('select', { title: 'How this light\'s colour goes over hers, as Photoshop\'s blend modes do' });
    for (const b of LIGHT_BLENDS) blend.append(el('option', { value: b, textContent: LIGHT_BLEND_NAMES[b] }));
    blend.value = l.blend;
    blend.onchange = () => { l.blend = blend.value as LightBlend; apply(); };
    const strength = scrubNumber({ value: l.strength, min: 0, max: 2, step: 0.05, reset: d.strength, label: `${name} light strength`, ...percent,
      onChange: (v) => { l.strength = v; apply(); } });
    const opacity = scrubNumber({ value: l.opacity, min: 0, max: 1, step: 0.01, reset: d.opacity, label: `${name} light opacity`, ...percent,
      onChange: (v) => { l.opacity = v; apply(); } });
    const title = name[0].toUpperCase() + name.slice(1);
    const head = withHelpButton(el('label', { className: 'check', title: `Light from ${lightWhere[name]}, the colour seen that way (Source), on what of her faces it` }, on, `${title} light`));
    const rows = [
      withHelpButton(el('div', { className: 'row wide', title: 'How this light\'s colour goes over hers, as Photoshop\'s blend modes do: Lighten keeps the lighter of the two in each channel; Screen and Add brighten more; Overlay and Soft light tint by it' },
        el('label', { textContent: 'Blend' }), blend)),
      withHelpButton(el('div', { className: 'row', title: 'How bright the light is: the colour seen that way, times this, before it\'s blended' },
        el('label', { textContent: 'Strength' }), strength.el)),
      withHelpButton(el('div', { className: 'row', title: 'How opaque the blend is where she faces the light: 0 for none, 100% the blend in full' },
        el('label', { textContent: 'Opacity' }), opacity.el)),
    ];
    return { name, head, rows };
  });
  const width = scrubNumber({ value: look.lineWidth, min: 0.5, max: 12, step: 0.5, reset: 3, label: 'Line width', format: (v) => v.toFixed(1),
    onChange: (v) => { look.lineWidth = v; apply(); } });
  const darken = scrubNumber({ value: look.darken, min: 0, max: 1, step: 0.05, reset: 0.65, label: 'Line darkness', ...percent,
    onChange: (v) => { look.darken = v; apply(); } });
  const gap = scrubNumber({ value: look.gap, min: 0, max: 0.03, step: 0.0005, reset: 0.001, label: 'Line threshold', format: (v) => `${(v * 100).toFixed(2)}%`,
    parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; },
    onChange: (v) => { look.gap = v; apply(); } });
  const outer = scrubNumber({ value: look.outer, min: 0, max: 1, step: 0.05, reset: 0.7, label: 'Outer edge', ...percent,
    onChange: (v) => { look.outer = v; sync(); apply(); } });
  const crease = scrubNumber({ value: look.crease, min: 0, max: 1, step: 0.05, reset: 0, label: 'Creases', ...percent,
    onChange: (v) => { look.crease = v; apply(); } });
  const folds = scrubNumber({ value: look.folds, min: 0, max: 1, step: 0.05, reset: 0.5, label: 'Folds', ...percent,
    onChange: (v) => { look.folds = v; apply(); } });
  const brush = el('select', { title: 'What the lines are drawn with' });
  const brushNames: Record<Brush, string> = { pencil: 'Pencil', ink: 'Ink', brush: 'Dry brush', charcoal: 'Charcoal', marker: 'Marker' };
  for (const b of BRUSHES) brush.append(el('option', { value: b, textContent: brushNames[b] }));
  brush.value = look.brush;
  brush.onchange = () => { look.brush = brush.value as Brush; apply(); };
  const wobble = scrubNumber({ value: look.wobble, min: 0, max: 12, step: 0.25, reset: 1.5, label: 'Line wobble', format: (v) => v.toFixed(2),
    onChange: (v) => { look.wobble = v; apply(); } });
  const wave = scrubNumber({ value: look.wave, min: 1, max: 60, step: 1, reset: 4, label: 'Line waves', format: (v) => v.toFixed(0),
    onChange: (v) => { look.wave = v; apply(); } });
  const colour = (label: string, key: 'diffuse' | 'shadow' | 'specular', title: string) => {
    const input = el('input', { type: 'color', value: look[key] });
    input.oninput = () => { look[key] = input.value; apply(); };
    return el('div', { className: 'row wide', title }, el('label', { textContent: label }), input);
  };
  const shine = scrubNumber({ value: look.shine, min: 0, max: 1, step: 0.05, reset: 0.25, label: 'Highlight', ...percent,
    onChange: (v) => { look.shine = v; apply(); } });
  const lightStrength = scrubNumber({ value: look.lightStrength, min: 0, max: 2, step: 0.05, reset: 1, label: 'Light strength', ...percent,
    onChange: (v) => { look.lightStrength = v; apply(); } });
  const shadowStrength = scrubNumber({ value: look.shadowStrength, min: 0, max: 2, step: 0.05, reset: 0.65, label: 'Shadow strength', ...percent,
    onChange: (v) => { look.shadowStrength = v; apply(); } });
  const rough = scrubNumber({ value: look.rough, min: 0, max: 2, step: 0.05, reset: 0.6, label: 'Roughness', ...percent,
    onChange: (v) => { look.rough = v; apply(); } });
  const roughRow = withHelpButton(el('div', { className: 'row', title: 'How rough and paint-like the changes between shadow, base and highlight are: dragged on in dry-brush streaks instead of blended, and the silhouette broken where the surface turns away. 0 for smooth.' },
    el('label', { textContent: 'Roughness' }), rough.el));
  const ragged = scrubNumber({ value: look.ragged, min: 0, max: 20, step: 0.5, reset: layer.ragged, label: 'Ragged outline', format: (v) => v.toFixed(1),
    onChange: (v) => { look.ragged = v; sync(); apply(); } });
  const raggedRow = withHelpButton(el('div', { className: 'row', title: 'How ragged the character\'s outline is, as a dry brush leaves a painted shape\'s edge: bitten into in notches and frayed hairs, across a band this many pixels deep (in a 1000-pixel-high picture). 0 for a clean edge.' },
    el('label', { textContent: 'Ragged outline' }), ragged.el));
  const raggedLines = scrubNumber({ value: look.raggedLines, min: 0, max: 1, step: 0.05, reset: layer.raggedLines, label: 'Bites the line', ...percent,
    onChange: (v) => { look.raggedLines = v; apply(); } });
  const raggedLinesRow = withHelpButton(el('div', { className: 'row', title: 'How far the ragged outline\'s bites eat into the line round the character\'s outer edge, in from its outer side: 0 to draw the line whole over them, 100% as deep as each bite goes into the paint. Grayed out without a Ragged outline, Lines or an Outer edge.' },
    el('label', { textContent: 'Bites the line' }), raggedLines.el));
  const edgeWobble = scrubNumber({ value: look.edgeWobble, min: 0, max: 0.6, step: 0.01, reset: layer.edge.amount, label: 'Edge wobble', ...percent,
    onChange: (v) => { look.edgeWobble = v; apply(); } });
  const edgeWaves = scrubNumber({ value: look.edgeWaves, min: 5, max: 200, step: 1, reset: layer.edge.waves, label: 'Edge waves', format: (v) => v.toFixed(0),
    onChange: (v) => { look.edgeWaves = v; apply(); } });
  const edgeRows = [
    withHelpButton(el('div', { className: 'row', title: 'How far the edge between shadow and light wobbles, in big ragged patches, tongues and islands of each, instead of following the form (0 for none)' },
      el('label', { textContent: 'Edge wobble' }), edgeWobble.el)),
    el('div', { className: 'row', title: 'How many of the edge wobble\'s patches fit along the character\'s height: more for smaller ones (its own size, apart from Texture size)' },
      el('label', { textContent: 'Edge waves' }), edgeWaves.el),
  ];
  const texOn = el('input', { type: 'checkbox', checked: look.textures });
  texOn.onchange = () => { look.textures = texOn.checked; apply(); };
  const lineRows = [
    el('div', { className: 'row', title: 'How wide the lines are, pixels in a 1000-pixel-high picture' }, el('label', { textContent: 'Width' }), width.el),
    el('div', { className: 'row', title: 'How much darker than the surface they\'re drawn on the lines are' }, el('label', { textContent: 'Darker' }), darken.el),
    withHelpButton(el('div', { className: 'row', title: 'How far in front of what\'s behind it an edge must be to get a line, as a share of the character\'s height. Lower draws lines where parts nearly touch (a sleeve resting on the coat); higher, only where they\'re well apart (an arm swung across the body).' },
      el('label', { textContent: 'Threshold' }), gap.el)),
    withHelpButton(el('div', { className: 'row', title: 'How strong the line round the character\'s outer edge is, against the scene, as a drawing\'s outline: 0 for none (the pseudo-splats\' outline alone), 100% as strong as its other lines' },
      el('label', { textContent: 'Outer edge' }), outer.el)),
    withHelpButton(el('div', { className: 'row', title: 'Lines where the surface turns sharply (a collar\'s fold, the hem of a coat) as well as along edges: 0 for none, more for gentler turns too.' },
      el('label', { textContent: 'Creases' }), crease.el)),
    withHelpButton(el('div', { className: 'row', title: 'Lines where the surface folds sharply inward, found on the picture: a sleeve sewn to the coat, a collar meeting the neck, where two parts run into each other. 0 for none, more for gentler folds too (from 75° to 30°). Not on the face.' },
      el('label', { textContent: 'Folds' }), folds.el)),
    el('div', { className: 'row wide', title: 'What the lines are drawn with' }, el('label', { textContent: 'Brush' }), brush),
    el('div', { className: 'row', title: 'How far the lines wander off the true edge, pixels in a 1000-pixel-high picture' }, el('label', { textContent: 'Wobble' }), wobble.el),
    el('div', { className: 'row', title: 'How many waves the wobble (and the brush\'s pressure) makes along the character\'s height' }, el('label', { textContent: 'Waves' }), wave.el),
  ];
  const pct1 = { format: (v: number) => `${(v * 100).toFixed(1)}%`, parse: percent.parse };
  type Fmt = Partial<{ format: (v: number) => string; parse: (t: string) => number | undefined }>;
  type PaintNumber = { [K in keyof PaintKnobs]: PaintKnobs[K] extends number ? K : never }[keyof PaintKnobs];
  const paintKnobs: [PaintNumber, string, number, number, number, Fmt, string][] = [
    ['amount', 'Paint', 0, 2, 0.05, percent, 'How much this texture\'s dabs vary the colour and break up the light\'s bands (Painted shading): 0 for none'],
    ['size', 'Texture size', 0.1, 4, 0.05, percent, 'How big this texture\'s dabs are: 100% is 48 across the character\'s height. The first texture\'s are also what the dry-brush streaks and broken silhouette are made from (the edge wobble has its own size, Edge waves).'],
    ['brightness', 'Brightness', 0, 0.6, 0.01, percent, 'How much lighter or darker each dab may be than the surface, either way'],
    ['saturation', 'Saturation', 0, 1, 0.01, percent, 'How much more or less saturated each dab may be, either way'],
    ['hue', 'Hue', 0, 60, 1, { format: (v) => `±${v.toFixed(0)}°` }, 'How far round the colour wheel each dab\'s colour may turn, either way'],
    ['warmth', 'Warmth', 0, 0.2, 0.005, pct1, 'How much warmer (toward orange) or cooler (toward blue) each dab may be'],
    ['shade', 'Shade', 0, 1, 0.01, percent, 'How far the dabs push the edges between shadow, base and highlight about'],
    ['bristles', 'Bristles', 0, 3, 0.05, percent, 'How strong the bristle streaks along each dab are'],
    ['stretch', 'Stretch', 1, 6, 0.1, { format: (v) => `${v.toFixed(1)}×` }, 'How long each dab is, times its width'],
  ];
  // Each texture: whether it's animated, then its knobs.
  const paintRows = paints.map((p, i) => {
    const anim = el('input', { type: 'checkbox', checked: p.animated });
    anim.onchange = () => { p.animated = anim.checked; apply(); };
    const name = `Texture ${i + 1}`;
    return [
      el('div', { className: 'sub-head', textContent: name }) as HTMLElement,
      withHelpButton(el('label', { className: 'check', title: 'Its dabs shake in place a few times a second: at the strokes\' steps while Animate strokes is on, else 6 times a second of their own' }, anim, 'Animated')),
      ...paintKnobs.map(([key, label, min, max, step, fmt, title]) => {
        const sc = scrubNumber({ value: p[key], min, max, step, reset: paintDefaults[i][key], label: `${name} ${label.toLowerCase()}`, ...fmt,
          onChange: (v) => { p[key] = v; apply(); } });
        return withHelpButton(el('div', { className: 'row', title }, el('label', { textContent: label }), sc.el)) as HTMLElement;
      }),
    ];
  }).flat();
  const texWobble = el('input', { type: 'checkbox', checked: look.wobbleTextures });
  texWobble.onchange = () => { look.wobbleTextures = texWobble.checked; sync(); apply(); };
  const texAmount = scrubNumber({ value: look.textureWobble, min: 0, max: 0.03, step: 0.001, reset: 0.006, label: 'Texture wobble', format: (v) => `${(v * 100).toFixed(1)}%`,
    parse: (t) => { const v = parseFloat(t); return Number.isFinite(v) ? v / 100 : undefined; },
    onChange: (v) => { look.textureWobble = v; apply(); } });
  const texAmountRow = el('div', { className: 'row', title: 'How far the textures are pushed about, a share of their width' }, el('label', { textContent: 'Amount' }), texAmount.el);
  const texWobbleRow = withHelpButton(el('label', { className: 'check', title: 'Wobble the character\'s textures as its lines wobble; while Animate strokes is on, redrawn at each of its steps (the paint dabs shaking with them), in time with the strokes' },
    texWobble, 'Wobble textures'));
  // Pseudo-splat: Gaussian splats made from the mesh.
  type Knob<T> = [{ [K in keyof T]: T[K] extends number ? K : never }[keyof T], string, number, number, number, Fmt, string];
  const times = { format: (v: number) => `${v.toFixed(2)}×` };
  const sizeFmt = { format: (v: number) => `${(v * 100).toFixed(2)}%`, parse: percent.parse };
  // Each kind's knobs, the same but for what's its own.
  const common = (what: string): Knob<SplatKnobs>[] => [
    ['size', 'Size', 0.0005, 0.03, 0.0005, sizeFmt, `How big each ${what} splat is (its spread across), a share of the character's height`],
    ['minSize', 'Min size', 0, 20, 0.25, { format: (v) => `${v.toFixed(2)} px` }, `The smallest each ${what} splat is drawn on the screen (its spread across), pixels in a 1000-pixel-high picture: further off they grow to it, and fewer are drawn, so they're strokes, not dots`],
    ['maxSize', 'Max size', 0.5, 40, 0.25, { format: (v) => `${v.toFixed(2)} px` }, `The largest each ${what} splat is drawn on the screen, pixels in a 1000-pixel-high picture: close up they stay touches of the brush, the painted figure showing through`],
    ['sizeJitter', 'Size jitter', 0, 1, 0.01, percent, `How much each ${what} splat's size varies, either way`],
    ['stretch', 'Stretch', 1, 8, 0.1, { format: (v) => `${v.toFixed(1)}×` }, `How long each ${what} splat is, times its width (1: round): its elongation, which the Brush rules pick its brush by`],
    ['opacity', 'Opacity', 0, 1, 0.01, percent, `How opaque each ${what} splat is: its stroke's opacity, as the Brush rules take it`],
    ['brightness', 'Brightness', 0, 0.5, 0.01, percent, `How much lighter or darker each ${what} splat may be, either way`],
    ['hue', 'Hue', 0, 60, 1, { format: (v) => `±${v.toFixed(0)}°` }, `How far round the colour wheel each ${what} splat's colour may turn, either way`],
  ];
  const fillKnobs: Knob<FillSplats>[] = [
    ['amount', 'Amount', 0, 1, 0.01, percent, 'How filled the surface is with splats: the share of 60,000 points scattered over it by area, each drawn only where the camera sees it'],
    ...common('fill'),
    ['flow', 'Flow', 0, 1, 0.01, percent, 'Which way the long fill splats lie: 0 any way, 100% down the body'],
    ['lift', 'Lift', 0, 4, 0.05, times, 'How far off the surface the fill splats may float, times their size: fuzz'],
  ];
  const outlineKnobs: Knob<OutlineSplats>[] = [
    ['amount', 'Amount', 0, 1, 0.01, percent, 'How filled the outline is with splats: the share of 60,000 points tried, each drawn where the surface turns edge-on and the camera sees it'],
    ['band', 'Width', 0.02, 1, 0.01, percent, 'How wide the outline\'s band is: how far from edge-on the surface may face and still get outline splats (fading in from its inner side)'],
    ...common('outline'),
    ['lift', 'Spill', 0, 2, 0.05, times, 'How far out the outline splats may reach: 0 keeps them hugging the edge, just inside it; 1 lets them reach about their own width past it'],
  ];
  const knobRows = <T extends SplatKnobs>(target: T, defaults: T, knobs: Knob<T>[], what: string) => knobs.map(([key, label, min, max, step, fmt, title]) => {
    const sc = scrubNumber({ value: target[key] as number, min, max, step, reset: defaults[key] as number, label: `Splat ${what} ${label.toLowerCase()}`, ...fmt,
      onChange: (v) => { (target as Record<string, unknown>)[key as string] = v; apply(); } });
    return el('div', { className: 'row', title }, el('label', { textContent: label }), sc.el) as HTMLElement;
  });
  const select = <T,>(value: T, set: (v: T) => void, label: string, title: string, options: [T, string][]) => {
    const sel = el('select', { title });
    for (const [v, name] of options) sel.append(el('option', { value: String(v), textContent: name }));
    sel.value = String(value);
    sel.onchange = () => { set(sel.value as T); apply(); };
    return el('div', { className: 'row wide', title }, el('label', { textContent: label }), sel) as HTMLElement;
  };
  // Each kind switched on and off by its own heading; its knobs stay, grayed out, while it's off.
  const kindSwitch = (kind: SplatKnobs, label: string, title: string) => {
    const box = el('input', { type: 'checkbox', checked: kind.on });
    box.onchange = () => { kind.on = box.checked; sync(); apply(); };
    return withHelpButton(el('label', { className: 'check sub-head sub-check', title }, box, label)) as HTMLElement;
  };
  const colourRow = select<PseudoSplatStyle['shading']>(splat.shading, (v) => (splat.shading = v), 'Colour', 'Whether the splats are lit in the character\'s shadow, light and highlight, or the mesh\'s colour as it is',
    [['lit', 'Lit'], ['flat', 'Unlit']]);
  const fillRows: HTMLElement[] = [
    ...knobRows(splat.fill, defaultSplatStyle.fill, fillKnobs, 'fill'),
    select<FillSplats['facing']>(splat.fill.facing, (v) => (splat.fill.facing = v), 'Facing', 'Whether the fill splats lie flat on the surface, turning with it, or face the camera',
      [['surface', 'Flat on the surface'], ['camera', 'The camera']]),
  ];
  const outlineRows = knobRows(splat.outline, defaultSplatStyle.outline, outlineKnobs, 'outline');
  const splatRows: HTMLElement[] = [
    colourRow,
    kindSwitch(splat.fill, 'Fill', 'Pseudo-splats over the surface: points scattered over the mesh by area, each kept only where the camera sees it, coloured from the mesh, and painted by the Brush rules among the scene\'s splats'),
    ...fillRows,
    kindSwitch(splat.outline, 'Outline', 'Pseudo-splats round the silhouette: the same points, kept only where the surface turns edge-on to the camera, long along the edge'),
    ...outlineRows,
  ];
  // (What a switch turns off is grayed out, never hidden: see panel.css's .inactive.)
  const dim = (r: HTMLElement, off: boolean) => r.classList.toggle('inactive', off);
  const sync = () => {
    for (const r of fillRows) dim(r, !splat.fill.on);
    for (const r of outlineRows) dim(r, !splat.outline.on);
    dim(colourRow, !splat.fill.on && !splat.outline.on);
    buttons.forEach((b, i) => b.setAttribute('aria-checked', String(shadings[i][0] === look.shading)));
    for (const r of lineRows) dim(r, !look.lines);
    dim(raggedLinesRow, !(look.ragged > 0) || !look.lines || !(look.outer > 0));
    for (const r of sideRows) dim(r, !look.sideOn);
    if (look.sideOn) { dim(sideSpreadRow, look.sideSource !== 'picture'); dim(sideReachRow, look.sideSource !== 'scene'); }
    for (const b of lightBlocks) {
      dim(b.head, !look.sideOn);
      for (const r of b.rows) dim(r, !look.sideOn || !lights[b.name].on);
    }
    for (const r of paintRows) dim(r, look.shading !== 'painted');
    dim(texAmountRow, !look.wobbleTextures);
  };
  sync();
  const colourRows = [
    colour('Light', 'diffuse', 'The colour of the light on the lit side'),
    el('div', { className: 'row', title: 'How bright the lit side is, times the light\'s colour (100%: as it is)' }, el('label', { textContent: 'Light strength' }), lightStrength.el),
    colour('Shadow', 'shadow', 'The colour of the shadow side'),
    el('div', { className: 'row', title: 'How deep the shadow is: 0 for none (the lit side\'s colour), 100% for the shadow\'s colour, more for deeper still in the same hue' }, el('label', { textContent: 'Shadow strength' }), shadowStrength.el),
    colour('Highlight', 'specular', 'The colour of the light\'s reflection, a small toon highlight'),
    el('div', { className: 'row', title: 'How bright the highlight is (0: none)' }, el('label', { textContent: 'Shine' }), shine.el),
  ];
  // Its groups, folded or open as they were left.
  const OPEN_KEY = 'monet.character.open';
  const openGroups: Record<string, boolean> = (() => { try { return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}'); } catch { return {}; } })();
  const group = (title: string, open: boolean, ...rows: HTMLElement[]) => groupOf(title, open, el('div', { className: 'body' }, ...rows));
  const groupOf = (title: string, open: boolean, body: HTMLElement) => {
    const d = el('details', { className: 'group', open: openGroups[title] ?? open }, el('summary', {}, title), body);
    d.addEventListener('toggle', () => {
      openGroups[title] = d.open;
      try { localStorage.setItem(OPEN_KEY, JSON.stringify(openGroups)); } catch { /* private mode */ }
    });
    return d;
  };
  container.append(
    group('Body', true, characterRow(), ...bodyRows()),
    group('Animation', true, ...moveRows(), swingRow()),
    group('Shading', true,
      withHelpButton(el('div', { className: 'row wide', title: 'How the character is shaded' },
        el('label', { textContent: 'Shading' }), el('div', { className: 'segmented small', role: 'radiogroup', ariaLabel: 'Shading' }, ...buttons))),
      ...colourRows),
    group('Paint', false, roughRow, raggedRow, raggedLinesRow, ...edgeRows, ...paintRows),
    group('Pseudo-splat', true, ...splatRows),
    group('Lights', true,
      withHelpButton(el('label', { className: 'check', title: 'Light from her left, her right and overhead, each the colour seen that way (Source), as she moves; each light with its own blend, strength and opacity below' },
        sideOn, 'Lights')),
      ...sideRows,
      ...lightBlocks.flatMap((b) => [b.head, ...b.rows])),
    group('Cast shadow', true, ...shadowRows()),
    group('Lines', false,
      withHelpButton(el('label', { className: 'check', title: 'Lines where the character\'s parts overlap (an arm\'s edge over its coat), where its cloth ends (a hem, a cuff), and round its outer edge (Outer edge)' },
        linesOn, 'Lines')),
      ...lineRows),
    group('Textures', false,
      withHelpButton(el('label', { className: 'check', title: 'The model\'s own textures; off, its colours alone' }, texOn, 'Textures')),
      texWobbleRow,
      texAmountRow),
  );
  // Groups turned on and off as a whole: their checkbox on the title line.
  checksIntoTitles(container);
  // Her own colour effects (see effects.ts): the picture's Effects panel,
  // the same cards and presets, for her alone (saved with the rest).
  try { layer.setEffects(look.effects); } catch { look.effects = []; layer.setEffects(null); }
  buildEffectsUI({
    get effects() { return layer.effects; },
    setEffects(e: ColorEffect[] | string | null) {
      layer.setEffects(e);
      look.effects = structuredClone(layer.effects);
      apply();
    },
  }, (title, openByDefault) => {
    const body = el('div', { className: 'body' });
    container.append(groupOf(title, openByDefault, body));
    return body;
  }, el);
}

/** Whether the hair and cloth swing (see dynamics.ts; remembered between visits). */
function swingRow() {
  const KEY = 'monet.swing';
  const saved = (() => { try { return localStorage.getItem(KEY); } catch { return null; } })();
  // (A link's, set with the rest of the physics, wins: and is saved.)
  if (physicsLink) { try { localStorage.setItem(KEY, dynamicsKnobs.on ? '1' : '0'); } catch { /* private mode */ } }
  else if (saved !== null) dynamicsKnobs.on = saved === '1';
  const box = el('input', { type: 'checkbox', checked: dynamicsKnobs.on });
  box.onchange = () => {
    dynamicsKnobs.on = box.checked;
    try { localStorage.setItem(KEY, box.checked ? '1' : '0'); } catch { /* private mode */ }
  };
  return withHelpButton(el('label', { className: 'check', title: 'Hair and cloth (skirts, a coat) swing as she moves, kept out of her body and limbs; off, they move stiffly with her' }, box, 'Hair and cloth swing'));
}

/**
 * How big the character is (and you, walking: its eye height, stride and
 * jump all scale with it), and how high it jumps, a multiple of its eye
 * height, so its size too (remembered between visits).
 */
/**
 * Who the character is, from CHARACTERS (remembered between visits); each
 * moves with the same picked idle, walk, run and jump. One whose model
 * isn't in public/characters here is grayed out.
 */
function characterRow() {
  const select = el('select', { title: 'Who the character is: each moves the same' });
  for (const c of CHARACTERS) select.append(el('option', { value: c.key, textContent: c.label, title: c.title }));
  const fromUrl = params.get('model');
  if (fromUrl) select.append(el('option', { value: '', textContent: fromUrl.split('/').pop() ?? fromUrl, title: fromUrl }));
  select.value = fromUrl ? '' : who.key;
  select.onchange = () => {
    const c = CHARACTERS.find((x) => x.key === select.value);
    if (!c) return;
    who = c;
    loadCharacter(c.url, c);
    try { localStorage.setItem(CHARACTER_KEY, c.key); } catch { /* private mode */ }
  };
  // (Grayed out where its model isn't there: the dev server answers a missing file with the page.)
  for (const option of select.options) {
    const c = CHARACTERS.find((x) => x.key === option.value);
    if (c) fetch(c.url, { method: 'HEAD' }).then((r) => {
      if (!r.ok || r.headers.get('content-type')?.includes('text/html')) { option.disabled = true; option.title = `${c.title} (not in public/characters here)`; }
    }).catch(() => { option.disabled = true; });
  }
  return withHelpButton(el('div', { className: 'row wide', title: 'Who the character is' }, el('label', { textContent: 'Character' }), select));
}

function bodyRows() {
  const KEY = 'monet.body';
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; } })();
  const base = { size: 1, jump: viewer.physics.jumpHeight, gravity: viewer.physics.gravity };
  const fromLink = linked('body', base, (): unknown => body);
  const body = { ...base, ...(fromLink ?? saved) };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(body)); } catch { /* private mode */ } };
  if (fromLink) save();
  viewer.bodySize = body.size;
  viewer.physics.jumpHeight = body.jump;
  viewer.physics.gravity = body.gravity;
  const size = scrubNumber({ value: body.size, min: 0.25, max: 4.5, step: 0.05, reset: 1, label: 'Size', format: (v) => `${v.toFixed(2)}×`,
    onChange: (v) => { body.size = v; viewer.bodySize = v; save(); } });
  const jump = scrubNumber({ value: body.jump, min: 0, max: 2, step: 0.05, reset: 0.3, label: 'Jump height', format: (v) => `${v.toFixed(2)}×`,
    onChange: (v) => { body.jump = v; viewer.physics.jumpHeight = v; save(); } });
  const gravity = scrubNumber({ value: body.gravity, min: 0.05, max: 4, step: 0.05, reset: 1, label: 'Gravity', format: (v) => `${v.toFixed(2)}g`,
    onChange: (v) => { body.gravity = v; viewer.physics.gravity = v; save(); } });
  return [
    withHelpButton(el('div', { className: 'row', title: 'How big the character is, times the height the camera was at when physics came on: its eye height, width, stride, walking pace and jumps all scale with it' },
      el('label', { textContent: 'Size' }), size.el)),
    withHelpButton(el('div', { className: 'row', title: 'How high the character jumps (Space), times its eye height, so it scales with Size' },
      el('label', { textContent: 'Jump height' }), jump.el)),
    withHelpButton(el('div', { className: 'row', title: 'How hard the character falls, times Earth\'s gravity (scaled to its size): lower is floatier (0.17 is the Moon), higher drops faster. Jumps still reach Jump height' },
      el('label', { textContent: 'Gravity' }), gravity.el)),
  ];
}

/**
 * The shadow the character casts on the scene: its colour, blend and
 * strength, where the light is and how wide, and how far it reaches
 * (remembered between visits; see MonetViewer.shadow).
 */
function shadowRows() {
  const KEY = 'monet.shadow';
  const fromLink = linked('shadow', defaultShadow, () => sh);
  const saved = fromLink ?? (() => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; } })();
  // (Only what's still a knob: an older visit's circle's sizes are dropped.)
  const sh: ShadowStyle = { ...defaultShadow };
  for (const k of Object.keys(defaultShadow) as (keyof ShadowStyle)[]) if (typeof saved[k] === typeof defaultShadow[k]) (sh as unknown as Record<string, unknown>)[k] = saved[k];
  if (!(CAST_SHADOW_BLENDS as readonly string[]).includes(sh.blend)) sh.blend = defaultShadow.blend;
  const apply = () => {
    Object.assign(viewer.shadow, sh);
    try { localStorage.setItem(KEY, JSON.stringify(sh)); } catch { /* private mode */ }
    viewer.layerChanged();
  };
  apply();
  const on = el('input', { type: 'checkbox', checked: sh.on });
  on.onchange = () => { sh.on = on.checked; sync(); apply(); };
  const colour = el('input', { type: 'color', value: sh.color });
  colour.oninput = () => { sh.color = colour.value; apply(); };
  const names: Record<CastShadowBlend, string> = {
    normal: 'Normal', multiply: 'Multiply', darken: 'Darken', 'color-burn': 'Colour burn', 'linear-burn': 'Linear burn',
    overlay: 'Overlay', 'soft-light': 'Soft light', color: 'Colour', luminosity: 'Luminosity', screen: 'Screen', lighten: 'Lighten',
  };
  const blend = el('select', { title: 'How the shadow\'s colour goes over the splats under it, as Photoshop\'s blend modes do' });
  for (const b of CAST_SHADOW_BLENDS) blend.append(el('option', { value: b, textContent: names[b] }));
  blend.value = sh.blend;
  blend.onchange = () => { sh.blend = blend.value as CastShadowBlend; apply(); };
  type Num = { [K in keyof ShadowStyle]: ShadowStyle[K] extends number ? K : never }[keyof ShadowStyle];
  const heights = { format: (v: number) => `${v.toFixed(2)}×` };
  const degrees = { format: (v: number) => `${v.toFixed(0)}°` };
  const knobs: [Num, string, number, number, number, Partial<typeof percent> | typeof heights, string][] = [
    ['strength', 'Strength', 0, 1, 0.01, percent, 'How strong the shadow is: 0 for none, 100% the blend at full'],
    ['direction', 'Direction', 0, 360, 1, degrees, 'Which way round the light is, fixed in the scene (not turning with the camera): the shadow falls the other way'],
    ['elevation', 'Height', 1, 90, 1, degrees, 'How high the light is over the horizon: low for a long shadow, 90° for straight down, a pool round her feet'],
    ['lightSize', 'Light size', 0, 60, 0.5, degrees, 'How wide the light looks, degrees across: 0 for a point and a hard edge; wider, a softer edge, sharp at her feet and softer the further the shadow falls from her'],
    ['reach', 'Reach', 0.1, 8, 0.05, heights, 'How far past her the shadow reaches, times her height: it fades out over the second half'],
    ['fade', 'Fade', 0, 1, 0.01, percent, 'How much lighter the shadow gets the further it falls from her: full at her feet, this much lighter where her head\'s shadow falls. 0 for even'],
  ];
  const rows: HTMLElement[] = [
    el('div', { className: 'row wide', title: 'The shadow\'s colour' }, el('label', { textContent: 'Colour' }), colour),
    withHelpButton(el('div', { className: 'row wide', title: 'How the shadow\'s colour goes over the splats under it, as Photoshop\'s blend modes do: Multiply darkens by it, Colour gives them its hue at their own lightness, Normal paints it over them' },
      el('label', { textContent: 'Blend' }), blend)) as HTMLElement,
    ...knobs.map(([key, label, min, max, step, fmt, title]) => {
      const sc = scrubNumber({ value: sh[key], min, max, step, reset: defaultShadow[key], label: `Shadow ${label.toLowerCase()}`, ...fmt,
        onChange: (v) => { sh[key] = v; apply(); } });
      return withHelpButton(el('div', { className: 'row', title }, el('label', { textContent: label }), sc.el)) as HTMLElement;
    }),
  ];
  // (Off, its knobs are grayed out, never hidden.)
  const sync = () => {
    for (const r of rows) r.classList.toggle('inactive', !sh.on);
  };
  sync();
  return [
    withHelpButton(el('label', { className: 'check', title: 'The shadow the character casts on the scene: her shape drawn from a light far off (a sun), and the splats behind her, seen from it, have a colour blended over them. It falls over steps and slopes as they are, and leaves her feet when she jumps.' },
      on, 'Cast shadow')) as HTMLElement,
    ...rows,
  ];
}

/**
 * Which hand-keyed idle, walk, run and jump the character uses, each from
 * any library (remembered between visits; see MonetViewer.MOVES).
 */
function moveRows() {
  const kinds: [MoveKind, string, string][] = [
    ['idle', 'Idle', 'How the character stands still'],
    ['walk', 'Walk', 'How the character walks'],
    ['run', 'Run', 'How the character runs (Shift)'],
    ['jump', 'Jump', 'How the character jumps (Space) and lands'],
  ];
  return kinds.map(([kind, label, title]) => {
    const KEY = `monet.move.${kind}`;
    const choices = MonetViewer.MOVES[kind];
    const fromLink = linked(`move.${kind}`, viewer.getMove(kind), () => viewer.getMove(kind));
    const saved = fromLink ?? (() => { try { return localStorage.getItem(KEY); } catch { return null; } })();
    if (saved && saved in choices) viewer.setMove(kind, saved);
    if (fromLink) { try { localStorage.setItem(KEY, viewer.getMove(kind)); } catch { /* private mode */ } }
    const select = el('select', { title: `${title}: each an animator's hand-keyed clip, retargeted onto it` });
    for (const [key, m] of Object.entries(choices)) select.append(el('option', { value: key, textContent: m.label, title: m.title }));
    select.value = viewer.getMove(kind);
    select.onchange = () => {
      viewer.setMove(kind, select.value);
      try { localStorage.setItem(KEY, select.value); } catch { /* private mode */ }
    };
    return withHelpButton(el('div', { className: 'row wide', title }, el('label', { textContent: label }), select));
  });
}

// --- Status: the collision building, or no floor to stand on.
const toast = $('toast');
let toastTimer = 0;
const showToast = (text: string | null, ms = 0) => {
  clearTimeout(toastTimer);
  toast.hidden = !text;
  toast.textContent = text ?? '';
  if (text && ms) toastTimer = window.setTimeout(() => (toast.hidden = true), ms);
};
// (The collision building and ready are on the loading card.)
viewer.onCollision = (g) => {
  if (g && viewer.physics.enabled && !viewer.physics.eyeHeight) showToast('No floor under the camera: move over one, then turn Physics off and on', 6000);
};

// --- Loading: the scene, the character and the collision, each with where
// it is. The camera's held until all three are in (see MonetViewer.loading);
// the card goes once they are, and stays to say what failed.
const loading = $('loading');
let sceneTitle = '';
let loadingHide = 0;
let loadingTick = 0;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
// (Built once and updated in place, so the spinners keep turning: each part's
// mark is drawn in CSS from its state, see .load-icon in style.css.)
const loadRow = (label: string, doing: string) => {
  const what = el('span', { className: 'what', textContent: label });
  const detail = el('span', { className: 'detail' });
  const fill = el('div');
  const bar = el('div', { className: 'bar' }, fill);
  const row = el('div', { className: 'load-row waiting' }, el('span', { className: 'load-icon', ariaHidden: 'true' }), what, detail, bar);
  loading.append(row);
  return (p: LoadPart, who = '') => {
    const now = performance.now();
    let text: string;
    if (p.state === 'loading') {
      text = p.progress !== undefined && p.progress < 1 ? `${Math.round(p.progress * 100)}%` : p.note ?? doing;
      if (p.since) text += ` · ${seconds(now - p.since)}`;
    } else if (p.state === 'ready') text = p.ms ? `ready · ${seconds(p.ms)}` : 'ready';
    else if (p.state === 'failed') text = `failed: ${p.note ?? 'unknown error'}`;
    else if (p.state === 'waiting') text = p.note ? `waiting ${p.note}` : 'waiting';
    else text = p.note ?? 'off';
    row.className = `load-row ${p.state}`;
    what.textContent = who ? `${label} · ${who}` : label;
    detail.textContent = detail.title = text;
    bar.hidden = !(p.state === 'loading' && p.progress !== undefined && p.progress < 1);
    fill.style.width = `${(p.progress ?? 0) * 100}%`;
  };
};
const loadTitle = el('div', { className: 'load-title' });
loading.append(loadTitle);
const sceneRow = loadRow('Scene', 'loading');
const charRow = loadRow('Character', 'loading');
const collisionRow = loadRow('Collision', 'building');
const loadFoot = el('div', { className: 'load-foot' });
loading.append(loadFoot);
const showLoading = (parts = viewer.loading, ready = viewer.ready) => {
  const failed = Object.values(parts).some((p) => p.state === 'failed');
  // (Nothing to say: physics turned off, say, with all else in.)
  if (ready && !failed && loading.hidden) return;
  clearTimeout(loadingHide);
  loading.hidden = false;
  loading.classList.toggle('done', ready && !failed);
  loadTitle.textContent = ready ? (failed ? sceneTitle : `${sceneTitle} · ready`) : `Loading ${sceneTitle}…`;
  loadTitle.title = sceneTitle;
  sceneRow(parts.scene);
  charRow(parts.character, characterName);
  collisionRow(parts.collision);
  loadFoot.textContent = ready ? (failed ? 'Some of it failed: the rest works' : '') : 'Moving starts once all three are in';
  // (The times count up while anything loads; the card goes a moment after all's in.)
  const busy = Object.values(parts).some((p) => p.state === 'loading');
  if (busy && !loadingTick) loadingTick = window.setInterval(() => showLoading(), 100);
  if (!busy && loadingTick) { clearInterval(loadingTick); loadingTick = 0; }
  // (What failed stays a while; a scene that failed, until another's picked.)
  if (ready && parts.scene.state !== 'failed') loadingHide = window.setTimeout(() => (loading.hidden = true), failed ? 8000 : 1200);
};
// The picture's held back (the page's paper) until the view's where it'll
// stay: the scene in and the floor under the camera found (see
// MonetViewer.viewSettled), so it's never seen from somewhere it then jumps
// from; she's put in once all's in.
const stageEl = $('stage');
viewer.onLoading = (parts, ready) => {
  stageEl.classList.toggle('holding', !viewer.viewSettled);
  showLoading(parts, ready);
};
stageEl.classList.toggle('holding', !viewer.viewSettled);

// --- Scenes: the sploot demo's picker at the top left (its samples, a file
// or URL of your own, a streamed scene's levels of detail), and a file
// dropped on the picture (a scene, or a sky), opened as the demo opens them
// (see ../../demo/open-scene.ts). The address bar keeps the scene (?scene=
// or ?url=), for a reload or the Camera menu's link.
const picker = scenePicker({
  scenes,
  onScene: (id) => { setSceneParam('scene', id); void showScene(id); },
  onOpen: (src) => { setSceneParam('url', typeof src === 'string' ? src : null); void openOwn(src); },
});
$('scene-slot').replaceWith(picker.el);
const flip = picker.flip;
function setSceneParam(key: 'scene' | 'url', value: string | null) {
  const u = new URL(location.href);
  for (const k of ['scene', 'url', 'up', 'lod']) u.searchParams.delete(k);
  if (value !== null) u.searchParams.set(key, value);
  history.replaceState(null, '', u);
}
/** Where the open scene came from, for share links: a sample's id or a URL (null: a file of yours, which a link can't carry). */
let sceneSrc: { scene: string } | { url: string } | null = null;
/** The colour the scene's own viewer shows behind it (SuperSplat's), its sky where it has no sky splats. */
let sceneBackground: string | null = null;
/** The open scene's level of detail (streamed scenes), for share links; a link's, for the first scene. */
let sceneLod: number | null = null;
let lodParam = params.has('lod') ? Number(params.get('lod')) : null;
/** The scene's name, for saved pictures. */
let sceneName = 'monet';
// The scene's starting view, for the Camera menu's Reset view.
let home: { camera?: Parameters<typeof viewer.controls.set>[0]; fov: number } = { fov: viewer.controls.fov };
function resetView() {
  viewer.controls.set({ fov: home.fov, roll: 0 });
  if (home.camera) viewer.controls.set(home.camera);
  else viewer.fit();
}
const status = statusLine(viewer, $('status'));

let loadAbort: AbortController | null = null;
/** The last scene loaded, to load again the other way up. */
let last: { src: string | File; camera?: Source['camera']; title: string; lod?: number } | null = null;
/**
 * Load `src` (a level of detail `lod` of a streamed one; `fit: false`, from
 * where the camera is, as for another level), the way up the Y-down box
 * says, cleaned up and simplified as the panel says. The loading card says
 * how it's going (see showLoading).
 */
async function load(src: string | File, camera: Source['camera'], title: string, more: { lod?: number; fit?: boolean } = {}) {
  loadAbort?.abort();
  const abort = (loadAbort = new AbortController());
  sceneTitle = title;
  sceneLod = more.lod ?? null;
  last = { src, camera, title, lod: more.lod };
  status.message('');
  try {
    await viewer.load(src, {
      up: flip.checked ? [0, -1, 0] : [0, 1, 0],
      cleanup: settings.cleanup(),
      simplify: settings.simplify(),
      signal: abort.signal,
      ...more,
    });
    if (abort.signal.aborted) return;
    sceneName = title;
    if (more.fit !== false) {
      home = { camera, fov: viewer.controls.fov };
      viewer.controls.set({ ...(camera ?? {}), roll: 0 });
      // Move speed (flying) to suit the scene, its target out on it first (see the demo's load).
      viewer.targetScene();
      viewer.controls.speed = viewer.suggestedSpeed();
    }
    // A link's view (where she stands and which way she looks), for the first scene only.
    if (camParam && applyViewParam(viewer, camParam)) camParam = null;
    status.count();
    // The panel's rule shares and the Stats, and the background it had last
    // time (or its own sky), as in the demo.
    settings.showStats();
    panel.applySceneSky(picker.current() ?? (typeof src === 'string' ? src : `file:${src.name}`), sceneBackground);
  } catch (e) {
    // (The loading card says why.)
    if (!abort.signal.aborted) console.error(`monet: couldn't load ${title}:`, e);
  }
}

/** A streamed scene's levels as chips (the finest with at most 1.5M splats by default), then load it. */
async function loadWithLevels(url: string, title: string, camera: Source['camera'], isCurrent = () => true) {
  const counts = await levelCounts(url);
  if (!isCurrent()) return;  // switched away meanwhile
  if (!counts) {
    picker.setLevels(null, 0, () => {});
    return load(url, camera, title);
  }
  // The finest of at most 1.5M splats, else the coarsest; one the GPU can't draw isn't offered.
  const max = viewer.gpuMaxSplats;
  const auto = defaultLevel(counts, max);
  const lod = lodParam !== null && lodParam >= 0 && lodParam < counts.length && counts[lodParam] <= max ? lodParam : auto;
  lodParam = null;  // only for the first scene
  // Another level keeps the current view.
  picker.setLevels(counts.map((count, i) => ({ count, auto: i === auto, tooMany: count > max })), lod, (i) => load(url, undefined, title, { lod: i, fit: false }));
  return load(url, camera, title, { lod });
}

let ownToken = 0;
let flipBySite = false;  // the Y-down box was set by a site (SuperSplat, Polycam), not by you
/** A file or URL of your own (or a link to a scene on SuperSplat, Polycam, Hugging Face or GitHub), as the demo opens it. */
async function openOwn(src: string | File) {
  panel.sceneLoading();
  sceneSrc = typeof src === 'string' ? { url: src } : null;
  sceneBackground = null;
  const token = ++ownToken;
  const name = sourceName(src);
  picker.own(name);
  picker.setLevels(null, 0, () => {});
  sceneTitle = name;
  loadAbort?.abort();
  viewer.findingScene(typeof src === 'string' ? 'finding it' : 'opening it');
  let found: Source;
  try {
    found = await openSource(src, viewer.canvas.clientWidth / Math.max(viewer.canvas.clientHeight, 1));
  } catch (e) {
    if (token === ownToken) viewer.findingScene('', (e as Error).message);
    return;
  }
  if (token !== ownToken) return;
  // A site that says which way is up sets it for its scene only.
  if (found.up) {
    flip.checked = found.up === '-y';
    flipBySite = true;
  } else if (flipBySite) {
    flip.checked = true;
    flipBySite = false;
  }
  if (found.fov) viewer.controls.fov = found.fov;
  sceneBackground = found.background;
  picker.own(found.name);
  if (typeof found.src === 'string') await loadWithLevels(found.src, found.name, found.camera, () => token === ownToken);
  else await load(found.src, undefined, found.name);
}

/** Show a sample scene, in the look it comes with (if it has one) unless `ownLook` (a link's look wins). */
async function showScene(id: string, ownLook = false) {
  panel.sceneLoading();
  const sc = scenes.find((x) => x.id === id) ?? scenes[0];
  sceneSrc = { scene: sc.id };
  if (sc.look && !ownLook) {
    const st = await decodeLook(sc.look);
    if (st) panel.applyShareState(st);
  }
  picker.select(sc.id);
  flip.checked = true;
  flipBySite = false;
  viewer.controls.fov = ((sc.fov ?? 50) * Math.PI) / 180;
  ownToken++;
  sceneBackground = null;
  await loadWithLevels(sc.url, sc.title, sc.camera, () => picker.current() === sc.id);
}

// The Y-down box: the scene loaded again the other way up (the collision's
// built for the way up it's loaded with).
flip.onchange = () => {
  flipBySite = false;
  if (last) void load(last.src, last.camera, last.title, { lod: last.lod });
};
const stage = $('stage');
stage.addEventListener('dragover', (e) => {
  e.preventDefault();
  stage.classList.add('drop');
});
stage.addEventListener('dragleave', () => stage.classList.remove('drop'));
stage.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('drop');
  const f = e.dataTransfer?.files[0];
  if (f && isSkyFile(f)) panel.setSkyFrom(f);
  else if (f) { setSceneParam('url', null); void openOwn(f); }
});

// The demo's Camera menu, at the bottom left: Walk or Fly (flying with
// physics: walls stop you, no falling), how dragging goes, the lens, the
// move speed (flying) and where the camera is.
const cameraUI = buildCameraUI(viewer, $('camera-panel'), el, resetView, openSections.Camera ?? false, (on) => rememberOpen('Camera', on));
// Monet's own under its bar: first or third person, physics, the collision
// shown, and the keys.
$('camera-panel').append($('view-bar'), $('keys'));
// Full screen (F) and a saved picture, at the bottom right (see stage-buttons.ts).
fullscreenButton($<HTMLButtonElement>('fullscreen'));
screenshotButton($<HTMLButtonElement>('screenshot'), viewer, () => sceneName);

// --- Camera and physics.
const viewButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];
const setView = (v: CameraView) => {
  viewer.view = v;
  viewButtons.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.view === v)));
};
viewButtons.forEach((b) => (b.onclick = () => setView(b.dataset.view as CameraView)));
setView(viewer.view);
window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement | null;
  if (e.code !== 'KeyV' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || t?.closest?.('input, select, textarea')) return;
  setView(viewer.view === 'third' ? 'first' : 'third');
});

const physicsOn = $<HTMLInputElement>('physics');
physicsOn.checked = viewer.physics.enabled;
physicsOn.onchange = () => {
  viewer.setPhysics(physicsOn.checked);
  if (!physicsOn.checked) showToast(null);
  else if (viewer.collision && !viewer.physics.eyeHeight) showToast('No floor under the camera: move over one, then turn Physics off and on', 6000);
};
const showCollision = $<HTMLInputElement>('show-collision');
showCollision.checked = viewer.showCollision;
showCollision.onchange = () => (viewer.showCollision = showCollision.checked);
const wallCamera = $<HTMLInputElement>('wall-camera');
wallCamera.checked = viewer.wallCollision;
wallCamera.onchange = () => (viewer.wallCollision = wallCamera.checked);
// (Keys go to the picture, not to whichever control was last clicked.)
for (const el of document.querySelectorAll<HTMLElement>('#view-bar button, #view-bar input, #corner-buttons button')) {
  el.addEventListener('change', () => el.blur());
  el.addEventListener('click', () => { if (el.tagName === 'BUTTON') el.blur(); });
}
// In the panel too, after a click or drag: but not from a field you're typing
// in (the controls and V leave keys from fields alone), a number clicked to
// type in, or a menu or colour picker still open (a menu lets go once picked).
// The keyboard's own focus stays where it is.
const panelEl = $('panel');
const typing = (el: Element) => el.matches('select, textarea, input[type=color], input[type=text]:not(.scrub), input[type=search], .scrub[data-editing]');
panelEl.addEventListener('pointerup', () => setTimeout(() => {
  const a = document.activeElement;
  if (a instanceof HTMLElement && panelEl.contains(a) && !typing(a)) a.blur();
}));
panelEl.addEventListener('change', (e) => { if (e.target instanceof HTMLSelectElement) e.target.blur(); });

// --- Share: a link to this scene, from here, with every setting (see share.ts).
async function shareLink() {
  const u = new URL(location.pathname, location.origin);
  const q = u.searchParams;
  if (sceneSrc && 'scene' in sceneSrc) q.set('scene', sceneSrc.scene);
  else if (sceneSrc) {
    q.set('url', sceneSrc.url);
    if (!flip.checked) q.set('up', 'y');
  }
  if (sceneLod !== null) q.set('lod', String(sceneLod));
  const model = params.get('model');
  if (model) q.set('model', model);
  if (viewer.view === 'first') q.set('view', 'first');
  if (viewer.mode === 'splat') q.set('mode', 'splat');
  q.set('cam', viewParam(viewer));
  q.set('look', await encodeLook({ ...panel.shareState(), monet: monetShareState() }));
  return u.href;
}
$('share').onclick = async () => {
  const url = await shareLink();
  let copied = true;
  try { await navigator.clipboard.writeText(url); } catch { copied = false; }
  if (!copied) history.replaceState(null, '', url);
  const without = sceneSrc ? '' : ' (without your file: it can\'t go in a link)';
  showToast((copied ? 'Link copied: this scene, from here, with every setting' : 'The link\'s in the address bar') + without, 3000);
};

// --- The pose blend, for watching the mechanics.
const blendEl = $('blend');
const bar = (w: number) => '█'.repeat(Math.round(w * 10)).padEnd(10, '·');
setInterval(() => {
  const s = viewer.character.state, h = viewer.physics.eyeHeight;
  blendEl.textContent = [
    `stand ${bar(s.idle)} ${s.idle.toFixed(2)}`,
    `walk  ${bar(s.walk)} ${s.walk.toFixed(2)}`,
    `run   ${bar(s.run)} ${s.run.toFixed(2)}`,
    `air   ${bar(s.air)} ${s.air.toFixed(2)}`,
    `land  ${bar(s.land)} ${s.land.toFixed(2)}`,
    `speed ${h ? (s.speed / h).toFixed(2) + ' eye heights/s' : '–'}`,
  ].join('\n');
}, 100);

// The first scene: a link's own (?url=, the way up ?up= says), or a sample.
{
  const url = params.get('url');
  if (url) {
    flip.checked = params.get('up') !== 'y';
    void openOwn(url);
  } else {
    void showScene(params.get('scene') ?? 'ginkgo', !!shared);
  }
}
