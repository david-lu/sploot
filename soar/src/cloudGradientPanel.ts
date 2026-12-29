import { scrubNumber } from '../../demo/scrub-number';
import {
  addCloudStop, bandWeight, BRUSHES, CLOUD_SOURCES, CLOUD_VALUES, editableGradient, MAX_CLOUD_STOPS, mixHex,
  moveCloudStop, removeCloudStop, stopColour, STOP_GAP, type CloudBlend, type GradientKey,
} from './cloudGradient';
import { lookColours } from './looks';
import { el, type Panel } from './panel';
import type { Options } from './share';

export function cloudGradientPanel(panel: Panel, section: HTMLElement, options: Options, apply: () => void) {
  const selections = { toward: { cloudGradient: 1, cloudBounceGradient: 1 }, away: { cloudGradient: 1, cloudBounceGradient: 1 } };
  let side = panel.direction, channel: GradientKey = 'cloudGradient';
  const edits = () => side === 'away' ? options.awayGradients : options;
  const active = () => editableGradient(edits(), channel, options.cloudHighlightSoftness);
  let gradient = active();
  let selected = 1, edge = Math.min(1, gradient.blends.length - 1);
  function commit() {
    gradient.enabled = true;
    edits()[channel] = gradient;
    apply();
  }
  panel.onDirectionChange(() => {
    side = panel.direction;
    selectStop(selections[side][channel]);
  });

  const button = (label: string, tip: string, click: () => void) => {
    const b = el('button', { type: 'button', title: tip }, label);
    b.onclick = click;
    return b;
  };
  const category = (key: GradientKey, name: string, tip: string) => button(name, tip, () => {
    channel = key;
    selectStop(selections[side][channel]);
  });
  const cloud = category('cloudGradient', 'Cloud colour', 'Map light on each cloud fold to its colour.');
  const bounce = category('cloudBounceGradient', 'Bounce light', 'Map the amount of reflected light to its colour.');
  const editor = el('div', { className: 'cloud-gradient' });
  section.append(el('div', { className: 'band-categories' }, cloud, bounce), editor);

  const low = el('span'), high = el('span');
  const note = el('p', { className: 'tip' });
  // Keep the input scale neutral. Only the points and the preview show paint.
  const handles = el('div', { className: 'band-handles' });
  const scale = el('div', { className: 'band-scale' }, handles);
  const preview = el('div', { className: 'band-ramp band-preview' });
  const indicator = el('div', { className: 'band-indicator' });
  const rail = el('div', { className: 'band-rail' }, scale, preview, indicator);
  editor.append(note, el('div', { className: 'band-caption' }, low, high), rail);
  panel.tip(editor, 'Click the scale to add a colour. Drag a point to change its light value.');

  const position = scrubNumber({
    min: 0, max: 100, value: 0, slider: true, format: v => v + '%', onChange: v => move(v / 100),
  });
  const add = button('+ Point', 'Add a point in the widest gap', () => {
    let width = 0, centre = 0;
    gradient.blends.forEach((_, i) => {
      const a = gradient.stops[i].at, b = gradient.stops[i + 1].at;
      if (b - a > width) { width = b - a; centre = (a + b) / 2; }
    });
    insert(centre);
  });
  const drop = button('Remove', 'Delete this point and join its neighbours', remove);
  const input = el('input', { type: 'color' });
  const hex = el('input', { type: 'text', className: 'band-hex', maxLength: 7, spellcheck: false, ariaLabel: 'Hex colour' });
  function paint(colour: string) {
    gradient.stops[selected][side] = colour;
    commit();
  }
  input.oninput = () => paint(input.value);
  hex.onfocus = () => hex.select();
  hex.onkeydown = e => { if (e.key === 'Enter') hex.blur(); };
  hex.onchange = () => {
    const value = hex.value.trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(value)) paint('#' + value.toLowerCase());
    else hex.value = input.value;
  };
  // Older saves may have pinned a palette colour before gradients were editable.
  const sources = () => CLOUD_SOURCES[side][channel];
  const defaults = () => lookColours(options.sunHeight, options.cloudPalette);
  const sourceKey = () => {
    const x = gradient.stops[selected].source;
    return channel === 'cloudGradient' ? sources()[CLOUD_VALUES.indexOf(x)] : x === 1 ? sources()[0] : undefined;
  };
  const relink = button('Follow sun', 'Use the preset colour at this sun height.', () => {
    const key = sourceKey();
    if (key) options[key] = defaults()[key];
    gradient.stops[selected][side] = null;
    apply();
  });
  const valueLabel = el('strong');
  const stopCard = el('div', { className: 'band-card' },
    el('div', { className: 'band-nav' }, valueLabel, el('span', { className: 'band-position' }, position.el), add, drop),
    el('div', { className: 'band-colours' }, input, hex, relink));
  const blendLabel = el('strong');
  const previous = button('‹', 'Previous transition', () => selectStop(edge - 1));
  const next = button('›', 'Next transition', () => selectStop(edge + 1));
  previous.setAttribute('aria-label', 'Previous transition');
  next.setAttribute('aria-label', 'Next transition');
  const sample = el('span', { className: 'band-sample' });
  const blendCard = el('div', { className: 'band-card' },
    el('div', { className: 'band-nav' }, blendLabel, sample, previous, next));
  editor.append(stopCard, blendCard);

  const slider = (key: Exclude<keyof CloudBlend, 'texture'>, label: string, tip: string, min = 0, max = 100) =>
    panel.slider(blendCard, {
      label, tip, min, max, step: 1, scale: 100, suffix: '%', value: gradient.blends[edge][key],
      set: v => { gradient.blends[edge][key] = v; commit(); },
    });
  slider('softness', 'Softness', 'Widen this transition from a sharp step to a smooth blend.');
  slider('bleed', 'Bleed', 'Let the lighter paint spread farther into the darker band.');
  const brush = panel.choice(blendCard, {
    label: 'Band texture', tip: 'Choose the brush for this transition only.', choices: [...BRUSHES], none: false,
    value: gradient.blends[edge].texture, set: v => { gradient.blends[edge].texture = v as CloudBlend['texture']; commit(); },
  });
  const strength = slider('strength', 'Texture amount', 'Brush pressure here, scaled by the overall cloud texture strength.', 0, 200);
  const size = slider('size', 'Mark size', 'Size of marks on this transition, relative to the overall cloud texture size.', 25, 400);
  const compare = button('', '', () => {
    const saved = edits()[channel];
    if (saved) saved.enabled = !saved.enabled;
    apply();
  });
  const reset = button('', '', () => {
    const preset = defaults();
    for (const key of sources()) options[key] = preset[key];
    edits()[channel] = null;
    selected = 1;
    apply();
  });
  editor.append(el('div', { className: 'band-actions' }, compare, reset));

  function selectStop(i: number) {
    selected = i;
    sync();
  }
  function insert(at: number) {
    const index = addCloudStop(gradient, options, at, channel);
    if (index < 0) {
      const nearest = gradient.stops.reduce((best, s, i) =>
        Math.abs(s.at - at) < Math.abs(gradient.stops[best].at - at) ? i : best, 0);
      selectStop(nearest);
      return;
    }
    selected = index;
    commit();
  }
  function remove() {
    if (selected === 0 || selected === gradient.stops.length - 1) return;
    removeCloudStop(gradient, selected);
    selected--;
    commit();
  }
  function move(at: number) {
    const old = gradient.stops[selected].at;
    moveCloudStop(gradient, selected, at);
    if (old !== gradient.stops[selected].at) commit();
    else sync();
  }
  scale.onclick = preview.onclick = e => {
    if ((e.target as HTMLElement).closest('button')) return;
    const box = scale.getBoundingClientRect(), x = (e.clientX - box.left) / box.width;
    const near = gradient.stops.findIndex(s => Math.abs(s.at - x) < STOP_GAP / 2);
    if (near >= 0) selectStop(near);
    else insert(x);
  };

  // Keep the same DOM node through a drag so capture and keyboard focus survive redraws.
  function makeHandle(i: number) {
    const key = button('', '', () => selectStop(i));
    key.className = 'grad-key';
    key.onpointerdown = e => {
      if (e.button !== 0) return;
      // Pointerdown precedes the change event on the previously focused field.
      // Commit its text to the old point before selecting or dragging the next.
      position.el.blur();
      hex.blur();
      selectStop(i);
      if (i === 0 || i === gradient.stops.length - 1) return;
      const width = scale.getBoundingClientRect().width, x = e.clientX, at = gradient.stops[i].at;
      key.setPointerCapture(e.pointerId);
      key.onpointermove = p => {
        if (key.hasPointerCapture(p.pointerId)) move(at + (p.clientX - x) / width);
      };
    };
    key.onlostpointercapture = () => { key.onpointermove = null; };
    key.onkeydown = e => {
      if (!['ArrowLeft', 'ArrowRight', 'Delete', 'Backspace'].includes(e.key)) return;
      e.preventDefault();
      selectStop(i);
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') move(gradient.stops[i].at + (e.key === 'ArrowLeft' ? -0.01 : 0.01));
      else { remove(); (handles.children[selected] as HTMLElement).focus(); }
    };
    return key;
  }

  const percent = (i: number) => Math.round(gradient.stops[i].at * 100) + '%';
  let scaleWidth = 0;
  function labelPoints() {
    // Always show the picked value. Prefer the endpoints when space is tight.
    const { stops } = gradient;
    const visible = [selected];
    for (const i of [0, stops.length - 1, ...stops.keys()]) {
      if (visible.every(j => Math.abs(stops[i].at - stops[j].at) * scaleWidth >= 27)) visible.push(i);
    }
    stops.forEach((_, i) => {
      (handles.children[i] as HTMLButtonElement).dataset.value = visible.includes(i) ? percent(i) : '';
    });
  }
  new ResizeObserver(([entry]) => {
    scaleWidth = entry.contentRect.width;
    labelPoints();
  }).observe(scale);

  function sync() {
    gradient = active();
    const { stops, blends } = gradient, last = stops.length - 1;
    const reflected = channel === 'cloudBounceGradient';
    selected = Math.min(selected, last);
    edge = Math.min(selected, last - 1);
    selections[side][channel] = selected;
    cloud.setAttribute('aria-pressed', String(!reflected));
    bounce.setAttribute('aria-pressed', String(reflected));
    low.textContent = reflected ? 'Sheltered' : 'Deep shadow';
    high.textContent = reflected ? 'Full bounce' : 'Full light';
    note.hidden = !reflected || (options.cloudBounce && options.cloudBounceAmount > 0);
    note.textContent = 'Enable Bounce light in Clouds and raise Bounce strength to see reflected colour.';
    const saved = edits()[channel], preset = defaults();
    compare.hidden = !saved;
    compare.textContent = saved?.enabled ? 'Show preset' : 'Restore edits';
    compare.title = saved?.enabled ? 'Compare with the original shading without losing your edits.'
      : 'Restore your last gradient. Editing the preset replaces those points.';
    reset.textContent = reflected ? 'Reset bounce gradient' : 'Reset cloud gradient';
    reset.title = 'Restore the preset colours and shading at the current sun height.';
    reset.disabled = !saved && sources().every(key => options[key] === preset[key]);
    const colours = stops.map(s => stopColour(options, s, side, channel));
    // Sample each interval separately so even a short, sharp band is visible.
    const strip = (start: number, end: number) => {
      const paint = [];
      const from = stops[start].at, span = stops[end].at - from;
      for (let i = start; i < end; i++) {
        for (let j = 0; j <= 32; j++) {
          const t = j / 32, at = stops[i].at + t * (stops[i + 1].at - stops[i].at);
          paint.push(mixHex(colours[i], colours[i + 1], bandWeight(t, blends[i])) + ' ' + (100 * (at - from) / span).toFixed(2) + '%');
        }
      }
      return 'linear-gradient(to right,' + paint.join(',') + ')';
    };
    preview.style.background = strip(0, last);
    if (handles.childElementCount !== stops.length) handles.replaceChildren(...stops.map((_, i) => makeHandle(i)));
    stops.forEach((s, i) => {
      const key = handles.children[i] as HTMLButtonElement;
      const fixed = i === 0 || i === last;
      key.style.left = s.at * 100 + '%';
      key.style.background = colours[i];
      key.style.cursor = fixed ? 'pointer' : 'ew-resize';
      key.classList.toggle('picked', i === selected);
      key.setAttribute('aria-pressed', String(i === selected));
      key.setAttribute('aria-label', (reflected ? 'Bounce' : 'Cloud') + ' colour at ' + percent(i));
      key.title = percent(i) + ' · ' + colours[i] + (fixed ? ' · Select to edit this colour.' : ' · Drag or use arrow keys to move. Delete removes this point.');
    });
    labelPoints();
    valueLabel.textContent = reflected ? 'Bounce value' : 'Light value';
    position.el.setAttribute('aria-label', valueLabel.textContent + ' (%)');
    drop.disabled = position.el.disabled = selected === 0 || selected === last;
    position.set(Math.round(stops[selected].at * 100),
      selected === 0 ? 0 : Math.round((stops[selected - 1].at + STOP_GAP) * 100),
      selected === last ? 100 : Math.round((stops[selected + 1].at - STOP_GAP) * 100));
    add.disabled = stops.length === MAX_CLOUD_STOPS;
    scale.style.cursor = preview.style.cursor = add.disabled ? 'pointer' : 'copy';
    scale.title = preview.title = add.disabled ? 'Eight points in use. Remove a point to add another.' : 'Click to add a colour at this value.';
    input.setAttribute('aria-label', (panel.singlePalette ? '' : side === 'away' ? 'Away ' : 'Toward sun ') + (reflected ? 'bounce' : 'cloud') + ' colour at ' + percent(selected));
    input.value = hex.value = colours[selected];
    const key = sourceKey();
    relink.disabled = stops[selected][side] === null && (!key || options[key] === preset[key]);
    blendLabel.textContent = percent(edge) + ' → ' + percent(edge + 1);
    indicator.style.marginLeft = stops[edge].at * 100 + '%';
    indicator.style.width = (stops[edge + 1].at - stops[edge].at) * 100 + '%';
    sample.style.background = strip(edge, edge + 1);
    previous.disabled = edge === 0;
    next.disabled = edge === last - 1;
    const b = blends[edge];
    panel.show('Softness', b.softness);
    panel.show('Bleed', b.bleed);
    brush.value = b.texture;
    panel.show('Texture amount', b.strength);
    panel.show('Mark size', b.size);
    strength.disabled = size.disabled = b.texture === 'Smooth';
  }
  sync();
  return sync;
}
