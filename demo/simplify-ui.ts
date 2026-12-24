// Merge and colour controls shared by Sploot and Monet.
import type { SplootViewer } from '../src';
import { scrubNumber } from './scrub-number';
import { withHelpButton } from './popup';
import type { Look } from './presets';
import { el } from './visual-panel';

/** Prepare a sample's saved look without applying it to the current scene. */
export function simplifyOptions({ merge, amount, colorTolerance, smooth, smoothColor, smoothTolerance }: Look['simplify']) {
  return { amount: merge ? amount : 0, colorTolerance, smoothColor: smooth ? smoothColor : 0, smoothTolerance };
}

export function simplifySettings(viewer: SplootViewer, params: URLSearchParams, changed: () => void) {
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
    simplify: { merge: mergeOn, amount: simplifyAmount, colorTolerance, smooth: smoothOn, smoothColor, smoothTolerance },
  });
  const simplifyOpts = () => simplifyOptions(get().simplify);

  const statsEl = el('dl', { className: 'stats' });
  /** After the scene's splats change: the page's own (see `changed`), and the Stats. */
  const showStats = () => {
    changed();
    drawStats();
  };
  const drawStats = () => {
    const n = (x: number) => x.toLocaleString();
    const rows: [string, string][] = [];
    const m = viewer.simplifyStats;
    if (m) rows.push(['Merged', `${n(m.input)} → ${n(m.output)}`], ['Simplify time', `${m.ms} ms`]);
    rows.push(['Drawn', n(viewer.splatCount)]);
    statsEl.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
  };

  const resimplify = async () => {
    await viewer.setSimplify(simplifyOpts());
    showStats();
  };

  function build(body: HTMLElement) {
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
      el('label', { className: 'check', title: 'Merge nearby splats of similar colour into fewer, bigger ones' }, mergeBox, 'Merge splats'),
      withHelpButton(simpRow,
        'Merges nearby splats of similar colour (and the same brush) into fewer, bigger ones, so the painting has fewer, bolder strokes. Higher merges across bigger areas.'),
      withHelpButton(tolRow,
        'How different in colour splats may be and still merge. Low keeps colours apart (and detail); high lets quite different colours merge into one splat.'),
      el('label', { className: 'check', title: 'Even out colour without removing any splats' }, smoothBox, 'Smooth colour'),
      withHelpButton(smoothRow,
        'Evens out colour without removing any splats: each splat takes the average colour of the splats around it whose colour is close to its own, so similar areas flatten into one colour while edges between different colours stay. Higher reaches across bigger areas. With Merge splats on too, colours are smoothed first. While it\'s on, Colour jitter shifts each smoothed patch as one instead of every stroke on its own.'),
      withHelpButton(smoothTolRow,
        'How different in colour a neighbour may be and still count toward a splat\'s average. Low evens out only near-identical colours and keeps more edges; high blends quite different colours together.'),
    );

    const set = (l: Look, prepared = false) => {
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

  return { build, stats: statsEl, drawStats, showStats };
}
