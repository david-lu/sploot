// The scene's cleanup (faint splats, sky bleed, floaters) and simplifying
// (merging splats, smoothing colour) as it loads, with the panel section
// that sets them and a Stats list of what they did: the demo's, and monet's.
import { defaultCleanup, type FloaterMethod, type SplootViewer } from '../src';
import { scrubNumber, type ScrubNumber } from './scrub-number';
import { closePopup, withHelpButton } from './popup';
import type { Look } from './presets';
import { el } from './visual-panel';

/** Prepare a sample's saved look without applying it to the current scene. */
export function processingOptions(look: Omit<Look, 'animation'>) {
  const { on, ...cleanup } = look.cleanup;
  const { merge, amount, colorTolerance, smooth, smoothColor, smoothTolerance } = look.simplify;
  return {
    cleanup: on ? cleanup : false as const,
    simplify: { amount: merge ? amount : 0, colorTolerance, smoothColor: smooth ? smoothColor : 0, smoothTolerance },
  };
}

/**
 * Cleanup and simplify for `viewer`'s scenes (?simplify= and ?smooth= in
 * `params` turn those on). `changed` is called after they've changed the
 * splats (the panel's rule shares, say). `build(body)` makes the section (returning its
 * part of a preset's look); `stats` lists what they did (`drawStats` again
 * once a scene's loaded).
 */
export function cleanupSettings(viewer: SplootViewer, params: URLSearchParams, changed: () => void) {
  let cleanupOn = true;
  let bleed = 0.5;
  let floaters: 'keep' | 'background' | 'remove' = 'remove';
  // How floaters are found, and each method's own strictness.
  let floaterMethod: FloaterMethod = defaultCleanup.floaterMethod;
  const floaterKnobs = {
    floaterSize: defaultCleanup.floaterSize,
    floaterSupport: defaultCleanup.floaterSupport,
    floaterStd: defaultCleanup.floaterStd,
    floaterRadius: defaultCleanup.floaterRadius,
    floaterDensity: defaultCleanup.floaterDensity,
  };
  // Merge splats and Smooth colour are each on or off by a checkbox; their
  // amounts are kept while off (?simplify= and ?smooth= turn them on).
  let simplifyAmount = Number(params.get('simplify') ?? 0);
  let mergeOn = simplifyAmount > 0;
  if (!mergeOn) simplifyAmount = 0.5;
  let colorTolerance = 0.15;
  let smoothTolerance = 0.15;
  let smoothColor = Number(params.get('smooth') ?? 0);
  let smoothOn = smoothColor > 0;
  if (!smoothOn) smoothColor = 0.5;
  // Its part of a preset's look: what it's set to.
  const get = (): Omit<Look, 'animation'> => ({
    cleanup: { on: cleanupOn, bleed, floaters, floaterMethod, ...floaterKnobs },
    simplify: { merge: mergeOn, amount: simplifyAmount, colorTolerance, smooth: smoothOn, smoothColor, smoothTolerance },
  });
  const cleanupOpts = () => processingOptions(get()).cleanup;
  const simplifyOpts = () => processingOptions(get()).simplify;

  // What cleanup and simplify did, for a Stats section.
  const statsEl = el('dl', { className: 'stats' });
  /** After the scene's splats change: the page's own (see `changed`), and the Stats. */
  const showStats = () => {
    changed();
    drawStats();
  };
  const drawStats = () => {
  const n = (x: number) => x.toLocaleString();
  const rows: [string, string][] = [];
  const s = viewer.cleanupStats;
  const m = viewer.simplifyStats;
  if (s) {
    const floatersDropped = floaters === 'remove' ? s.floaters : 0;
    rows.push(
      ['Loaded', n(s.input)],
      ['Faint, dropped', n(s.removed - floatersDropped)],
      ['Floaters', `${n(s.floaters)} ${floaters === 'remove' ? 'dropped' : floaters === 'keep' ? 'kept' : 'behind'}`],
      ['Sky bleed', `${n(s.bleed)} behind`],
      ['Background', `${n(s.background)} behind`],
      ['Cleanup time', `${s.ms} ms`],
    );
  } else {
    rows.push(['Cleanup', 'off']);
  }
  if (m) rows.push(['Merged', `${n(m.input)} → ${n(m.output)}`], ['Simplify time', `${m.ms} ms`]);
  rows.push(['Drawn', n(viewer.splatCount)]);
  statsEl.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
  };

  const resimplify = async () => {
    await viewer.setSimplify(simplifyOpts());
    showStats();
  };
  const recleanup = async () => {
    await viewer.setCleanup(cleanupOpts());
    showStats();
  };

  // A row with a ? button that shows what it does in a popup.
  const withHelp = (row: HTMLElement, text: string | (() => string)): HTMLElement[] => [withHelpButton(row, text)];

  /**
   * The Cleanup & simplify section, into `body`. Returns its part of a
   * preset's look (see Look), to read and set.
   */
  function buildCleanupUI(body: HTMLElement) {
    const clean = el('input', { type: 'checkbox', checked: true });
    clean.onchange = () => { cleanupOn = clean.checked; recleanup(); };
    const bleedIn = scrubNumber({ value: bleed, min: 0, max: 1, step: 0.05, live: false, label: 'Sky bleed', format: (v) => v.toFixed(2), onChange: (v) => { bleed = v; recleanup(); } });
    const floatSel = el('select');
    for (const f of ['remove', 'background', 'keep']) floatSel.append(el('option', { value: f, textContent: f === 'background' ? 'push behind' : f }));
    // Floater method, and a strictness row per method (only the chosen one's show).
    const methods: [FloaterMethod, string, string][] = [
      ['components', 'Free pieces', 'Pieces of the scene that float free of the main body (a coarse grid of where the scene is solid, each splat counting over the space it covers, split into connected pieces). Fast. Catches clumps, faint or solid, but not haze that touches the scene.'],
      ['local', 'Local density', 'See-through splats in a neighbourhood far less dense than the splats around them, like the local outlier factor. Density counts each splat by its size and opacity, so a few big splats are as dense as many small ones. Finds haze hanging over the ground, and leaves far, naturally sparse parts of the scene alone. Misses dense clumps.'],
      ['combined', 'Free pieces + local density', 'Both: free-floating clumps and haze that touches the scene. Takes a second or two longer to load.'],
      ['support', 'Solid support', 'Splats that add next to nothing to any solid part of the scene (splat-transform\'s filter-floaters): the opacity of every splat is summed into a fine voxel grid, and a splat that doesn\'t add to a solid voxel goes. Only catches very faint ones.'],
      ['statistical', 'Statistical outliers', 'Splats much farther from their 20 nearest neighbours than the scene\'s average (statistical outlier removal, as in Open3D). One threshold for the whole scene, so it also takes far, sparse parts.'],
      ['radius', 'Radius outliers', 'Splats with fewer than 8 others within a radius (radius outlier removal, as in Open3D). One radius for the whole scene, so it also takes far, sparse parts.'],
    ];
    const methodSel = el('select');
    for (const [m, label] of methods) methodSel.append(el('option', { value: m, textContent: label }));
    methodSel.value = floaterMethod;
    type Knob = keyof typeof floaterKnobs;
    const knobRows: [Knob, HTMLElement][] = [];
    const knobInputs: [Knob, ScrubNumber, number][] = [];
    // (scale: shown as value x scale, e.g. a share as a percentage.)
    const knob = (key: Knob, label: string, min: number, max: number, step: number, format: (v: number) => string, title: string, scale = 1) => {
      const scrub = scrubNumber({ value: floaterKnobs[key] * scale, min, max, step, reset: defaultCleanup[key] * scale, live: false, label, format, onChange: (v) => { floaterKnobs[key] = v / scale; recleanup(); } });
      knobInputs.push([key, scrub, scale]);
      const row = el('div', { className: 'row wide', title }, el('label', { textContent: label }), scrub.el);
      knobRows.push([key, row]);
      return row;
    };
    const knobs = [
      knob('floaterSize', 'Smallest piece', 0.001, 0.2, 0.001, (v) => `${+(v * 100).toFixed(1)}%`, 'Pieces lighter than this share of the biggest piece are floaters. Higher removes more'),
      knob('floaterDensity', 'Density below', 0.1, 30, 0.1, (v) => `${+v.toFixed(1)}%`, 'A see-through splat whose neighbourhood is less dense than this share of the density around it is a floater. Higher removes more', 100),
      knob('floaterSupport', 'Solid at', 0.02, 0.95, 0.01, (v) => v.toFixed(2), 'Opacity a voxel needs to count as solid. Higher removes more'),
      knob('floaterStd', 'Std devs', 0.5, 5, 0.1, (v) => v.toFixed(1), 'Standard deviations past the average neighbour distance that make a floater. Lower removes more'),
      knob('floaterRadius', 'Radius', 1, 10, 0.1, (v) => `${v.toFixed(1)}× spacing`, 'The search radius, in multiples of the scene\'s typical spacing between splats. Lower removes more'),
    ];
    const methodRow = el('div', { className: 'row wide' }, el('label', { textContent: 'Find by' }), methodSel);
    const methodHelp = withHelp(methodRow, () => methods.find(([m]) => m === floaterMethod)![2]);
    const syncFloaters = () => {
      const off = floaters === 'keep';
      methodRow.classList.toggle('inactive', off);
      if (off) closePopup();
      const shown: Knob[] = floaterMethod === 'combined' ? ['floaterSize', 'floaterDensity']
        : [({ components: 'floaterSize', local: 'floaterDensity', support: 'floaterSupport', statistical: 'floaterStd', radius: 'floaterRadius' } as const)[floaterMethod]];
      for (const [k, row] of knobRows) row.classList.toggle('inactive', off || !shown.includes(k));
    };
    methodSel.onchange = () => { floaterMethod = methodSel.value as FloaterMethod; syncFloaters(); recleanup(); };
    floatSel.onchange = () => { floaters = floatSel.value as typeof floaters; syncFloaters(); recleanup(); };
    syncFloaters();
    // Merge splats and Smooth colour: a checkbox each, with its amount and
    // colour tolerance (greyed while off).
    const mergeBox = el('input', { type: 'checkbox', checked: mergeOn });
    const smoothBox = el('input', { type: 'checkbox', checked: smoothOn });
    const simp = scrubNumber({ value: simplifyAmount, min: 0.05, max: 1, step: 0.05, live: false, label: 'Merge amount', format: (v) => v.toFixed(2), onChange: (v) => { simplifyAmount = v; if (mergeOn) resimplify(); } });
    const smooth = scrubNumber({ value: smoothColor, min: 0.05, max: 1, step: 0.05, live: false, label: 'Smooth amount', format: (v) => v.toFixed(2), onChange: (v) => { smoothColor = v; if (smoothOn) resimplify(); } });
    const tol = scrubNumber({ value: colorTolerance, min: 0.02, max: 0.6, step: 0.01, live: false, label: 'Merge colour tolerance', format: (v) => v.toFixed(2), onChange: (v) => { colorTolerance = v; if (mergeOn) resimplify(); } });
    const smoothTol = scrubNumber({ value: smoothTolerance, min: 0.02, max: 0.6, step: 0.01, live: false, label: 'Smooth colour tolerance', format: (v) => v.toFixed(2), onChange: (v) => { smoothTolerance = v; if (smoothOn) resimplify(); } });
    const simpRow = el('div', { className: 'row' }, el('label', { textContent: 'Amount' }), simp.el);
    const smoothRow = el('div', { className: 'row' }, el('label', { textContent: 'Amount' }), smooth.el);
    const tolRow = el('div', { className: 'row' }, el('label', { textContent: 'Colour tolerance' }), tol.el);
    const smoothTolRow = el('div', { className: 'row' }, el('label', { textContent: 'Colour tolerance' }), smoothTol.el);
    const simpState = () => {
      for (const r of [simpRow, tolRow]) r.classList.toggle('inactive', !mergeOn);
      for (const r of [smoothRow, smoothTolRow]) r.classList.toggle('inactive', !smoothOn);
    };
    mergeBox.onchange = () => { mergeOn = mergeBox.checked; simpState(); resimplify(); };
    smoothBox.onchange = () => { smoothOn = smoothBox.checked; simpState(); resimplify(); };
    simpState();
    body.append(
      el('div', { className: 'sub-head', textContent: 'Simplify' }),
      el('label', { className: 'check', title: 'Merge nearby splats of similar colour into fewer, bigger ones' }, mergeBox, 'Merge splats'),
      ...withHelp(simpRow,
        'Merges nearby splats of similar colour (and the same brush) into fewer, bigger ones, so the painting has fewer, bolder strokes. Higher merges across bigger areas.'),
      ...withHelp(tolRow,
        'How different in colour splats may be and still merge. Low keeps colours apart (and detail); high lets quite different colours merge into one splat.'),
      el('label', { className: 'check', title: 'Even out colour without removing any splats' }, smoothBox, 'Smooth colour'),
      ...withHelp(smoothRow,
        'Evens out colour without removing any splats: each splat takes the average colour of the splats around it whose colour is close to its own, so similar areas flatten into one colour while edges between different colours stay. Higher reaches across bigger areas. With Merge splats on too, colours are smoothed first. While it\'s on, Colour jitter shifts each smoothed patch as one instead of every stroke on its own.'),
      ...withHelp(smoothTolRow,
        'How different in colour a neighbour may be and still count toward a splat\'s average. Low evens out only near-identical colours and keeps more edges; high blends quite different colours together.'),
      el('div', { className: 'sub-head', textContent: 'Cleanup' }),
      ...withHelp(el('div', { className: 'row wide' }, el('label', { textContent: 'Cleanup' }), clean),
        'Sorts the scene\'s splats when it loads: drops almost invisible ones, and finds the far surroundings (sky, distant trees), sky bleed and floaters (below), so the foreground always paints over them. Off draws every splat as it was trained.'),
      ...withHelp(el('div', { className: 'row wide' }, el('label', { textContent: 'Sky bleed' }), bleedIn.el),
        'Faint splats inside the scene that have the colour of the sky: training leaves them along edges seen against the sky, and as strokes they smear sky over the foreground. They are drawn behind it. Higher finds more of them; 0 is off.'),
      ...withHelp(el('div', { className: 'row wide' }, el('label', { textContent: 'Floaters' }), floatSel),
        'Training noise hanging in the air: clumps floating free of the scene, and haze. Remove drops them, push behind draws them behind the foreground, keep leaves them as they are.'),
      ...methodHelp,
      ...knobs,
    );

    // Set them (and the panel); the scene is cleaned up or simplified again only if that changed.
    const set = (l: Look, prepared = false) => {
      const cleanBefore = JSON.stringify(cleanupOpts());
      ({ on: cleanupOn, bleed, floaters, floaterMethod } = l.cleanup);
      for (const k of Object.keys(floaterKnobs) as Knob[]) floaterKnobs[k] = l.cleanup[k];
      clean.checked = cleanupOn;
      bleedIn.set(bleed);
      floatSel.value = floaters;
      methodSel.value = floaterMethod;
      for (const [k, scrub, scale] of knobInputs) scrub.set(floaterKnobs[k] * scale);
      syncFloaters();
      if (!prepared && JSON.stringify(cleanupOpts()) !== cleanBefore) recleanup();

      const simpBefore = JSON.stringify(simplifyOpts());
      ({ merge: mergeOn, amount: simplifyAmount, colorTolerance, smooth: smoothOn, smoothColor, smoothTolerance } = l.simplify);
      mergeBox.checked = mergeOn;
      smoothBox.checked = smoothOn;
      simp.set(simplifyAmount);
      smooth.set(smoothColor);
      tol.set(colorTolerance);
      smoothTol.set(smoothTolerance);
      simpState();
      if (!prepared && JSON.stringify(simplifyOpts()) !== simpBefore) resimplify();
    };
    return { get, set };
  }

  return { build: buildCleanupUI, stats: statsEl, drawStats, showStats };
}
