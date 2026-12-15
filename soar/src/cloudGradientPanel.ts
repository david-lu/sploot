import {
  addCloudStop, bandWeight, BRUSHES, MAX_CLOUD_STOPS, mixHex, moveCloudStop, newBounceGradient, newCloudGradient,
  removeCloudStop, stopColour, STOP_GAP, type Bearing, type CloudBlend, type GradientKey, type GradientSettings,
} from './cloudGradient';
import type { Look } from './looks';
import { el, type Panel } from './panel';

const sides: Bearing[] = ['toward', 'away'];

export function cloudGradientPanel(panel: Panel, options: Look & GradientSettings, apply: () => void) {
  const section = panel.section('Cloud gradient');
  let channel: GradientKey = 'cloudGradient';
  const active = () => options[channel] ?? (channel === 'cloudGradient'
    ? newCloudGradient(options.cloudHighlightSoftness) : newBounceGradient());
  let gradient = active();
  let selected = 1, edge = Math.min(1, gradient.blends.length - 1);
  const commit = (enabled = true) => {
    gradient.enabled = enabled;
    options[channel] = gradient;
    apply();
  };
  const categories = el('div', { className: 'band-categories' });
  section.append(categories);
  const category = (key: GradientKey, name: string, label: string, tip: string) => {
    const button = el('button', { type: 'button', title: tip }, name);
    categories.append(button);
    const row = el('div');
    section.append(row);
    const toggle = panel.toggle(row, { label, tip, value: false, set: commit });
    let last = 1;
    button.onclick = () => {
      if (key === channel) return;
      channel = key;
      selected = last;
      sync();
    };
    return () => {
      if (channel === key) last = selected;
      row.hidden = channel !== key;
      toggle.checked = !!options[key]?.enabled;
      button.setAttribute('aria-pressed', String(channel === key));
      button.classList.toggle('enabled', toggle.checked);
    };
  };
  const syncCloud = category('cloudGradient', 'Cloud colour', 'Use cloud gradient',
    'Replace the preset’s internal bands and brush strokes. Switch off to compare without losing edits.');
  const syncBounce = category('cloudBounceGradient', 'Bounce light', 'Use bounce gradient',
    'Tint reflected light independently of the cloud colours. Bounce strength sets the overall amount.');
  const editor = el('div', { className: 'cloud-gradient' });
  section.append(editor);
  const bar = el('div', { className: 'band-ramp', title: 'Click to insert a colour stop' });
  const rows = sides.map(side => el('div', { className: 'band-strip', title: side === 'toward' ? 'Toward the sun' : 'Away from the sun' }));
  bar.append(...rows);
  const handles = el('div', { className: 'band-handles' });
  const indicator = el('div', { className: 'band-indicator' });
  const rail = el('div', { className: 'band-rail' }, bar, indicator, handles);
  const low = el('span'), high = el('span');
  const note = el('p', { className: 'tip' });
  editor.append(note, el('div', { className: 'band-caption' }, low, high), rail);
  panel.tip(editor, 'Top faces the sun. Bottom faces away. Click a strip to add a stop or drag a handle to move it.');

  const button = (label: string, tip: string, click: () => void) => {
    const b = el('button', { type: 'button', title: tip }, label);
    b.onclick = click;
    return b;
  };
  const stopLabel = el('strong');
  const position = el('input', { type: 'number', step: '1' });
  position.setAttribute('aria-label', 'Stop position (%)');
  position.onchange = () => move(position.valueAsNumber / 100);
  const add = button('+ Stop', 'Add a stop in the widest gap', () => {
    let width = 0, centre = 0;
    gradient.blends.forEach((_, i) => {
      const a = gradient.stops[i].at, b = gradient.stops[i + 1].at;
      if (b - a > width) { width = b - a; centre = (a + b) / 2; }
    });
    insert(centre);
  });
  const drop = button('Remove', 'Delete this stop and join its neighbours', remove);
  const stopCard = el('div', { className: 'band-card' },
    el('div', { className: 'band-nav' }, stopLabel, el('span', { className: 'band-position' }, position, '%'), add, drop));
  const colours = el('div', { className: 'band-colours' });
  const pickers = sides.map(side => {
    const name = side === 'toward' ? 'Toward sun' : 'Away';
    const input = el('input', { type: 'color' });
    input.setAttribute('aria-label', name + ' stop colour');
    input.oninput = () => { gradient.stops[selected][side] = input.value; commit(); };
    const relink = button('↺', 'Follow the preset and sun height again', () => { gradient.stops[selected][side] = null; commit(); });
    relink.setAttribute('aria-label', 'Relink ' + name.toLowerCase() + ' colour');
    colours.append(el('div', {}, el('label', {}, name, input), relink));
    return { input, relink };
  });
  stopCard.append(colours);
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
  const reset = panel.button(editor, {
    label: 'Reset cloud gradient', tip: 'Return to four linked colours and restore the preset shading.',
    click: () => {
      options[channel] = null;
      selected = 1;
      apply();
    },
  });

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
  bar.onclick = e => {
    const box = bar.getBoundingClientRect(), x = (e.clientX - box.left) / box.width;
    const near = gradient.stops.findIndex(s => Math.abs(s.at - x) < STOP_GAP / 2);
    if (near >= 0) selectStop(near);
    else insert(x);
  };

  // Keep the same DOM node through a drag so capture and keyboard focus survive redraws.
  function makeHandle(i: number) {
    const key = button('', 'Select or drag. Use the arrow keys to move or Delete to remove.', () => selectStop(i));
    key.className = 'grad-key';
    key.onpointerdown = e => {
      if (e.button !== 0) return;
      selectStop(i);
      if (i === 0 || i === gradient.stops.length - 1) return;
      const width = bar.getBoundingClientRect().width, x = e.clientX, at = gradient.stops[i].at;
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

  function sync() {
    gradient = active();
    const { stops, blends } = gradient, last = stops.length - 1;
    const reflected = channel === 'cloudBounceGradient';
    selected = Math.min(selected, last);
    edge = Math.min(selected, last - 1);
    syncCloud();
    syncBounce();
    low.textContent = reflected ? 'Sheltered' : 'Deep shadow';
    high.textContent = reflected ? 'Full bounce' : 'Light';
    note.hidden = !reflected;
    note.textContent = options.cloudBounce && options.cloudBounceAmount > 0
      ? 'Colour reflected onto lower folds. Bounce strength controls how much light reaches them.'
      : 'To see this gradient, enable Bounce light in Clouds and raise Bounce strength above zero.';
    reset.textContent = reflected ? 'Reset bounce gradient' : 'Reset cloud gradient';
    reset.title = reflected ? 'Restore the preset’s reflected light and linked bounce colours.' : 'Restore the preset cloud colours and shading.';
    reset.disabled = !options[channel];
    const colours = sides.map(side => stops.map(s => stopColour(options, s, side, channel)));
    // Sample each interval separately so even a short, sharp band is visible.
    const strip = (row: string[], start: number, end: number) => {
      const paint = [];
      const from = stops[start].at, span = stops[end].at - from;
      for (let i = start; i < end; i++) {
        for (let j = 0; j <= 32; j++) {
          const t = j / 32, at = stops[i].at + t * (stops[i + 1].at - stops[i].at);
          paint.push(mixHex(row[i], row[i + 1], bandWeight(t, blends[i])) + ' ' + (100 * (at - from) / span).toFixed(2) + '%');
        }
      }
      return 'linear-gradient(to right,' + paint.join(',') + ')';
    };
    rows.forEach((row, i) => { row.style.background = strip(colours[i], 0, last); });
    if (handles.childElementCount !== stops.length) handles.replaceChildren(...stops.map((_, i) => makeHandle(i)));
    stops.forEach((s, i) => {
      const key = handles.children[i] as HTMLButtonElement;
      key.style.left = s.at * 100 + '%';
      key.style.background = 'linear-gradient(' + colours[0][i] + ' 50%, ' + colours[1][i] + ' 50%)';
      key.classList.toggle('picked', i === selected);
      key.setAttribute('aria-pressed', String(i === selected));
      key.setAttribute('aria-label', (reflected ? 'Bounce' : 'Cloud') + ' stop ' + (i + 1) + ' at ' + Math.round(s.at * 100) + '%');
    });
    stopLabel.textContent = 'Stop ' + (selected + 1);
    drop.disabled = position.disabled = selected === 0 || selected === last;
    position.min = String(Math.round(((stops[selected - 1]?.at ?? 0) + STOP_GAP) * 100));
    position.max = String(Math.round(((stops[selected + 1]?.at ?? 1) - STOP_GAP) * 100));
    position.valueAsNumber = Math.round(stops[selected].at * 100);
    add.disabled = stops.length === MAX_CLOUD_STOPS;
    bar.style.cursor = add.disabled ? 'pointer' : 'copy';
    bar.title = add.disabled ? 'Eight stops in use. Remove a stop to add another.' : 'Click to insert a colour stop';
    pickers.forEach(({ input, relink }, i) => {
      input.value = colours[i][selected];
      relink.disabled = stops[selected][sides[i]] === null;
    });
    blendLabel.textContent = 'Blend ' + (edge + 1) + ' → ' + (edge + 2);
    indicator.style.marginLeft = stops[edge].at * 100 + '%';
    indicator.style.width = (stops[edge + 1].at - stops[edge].at) * 100 + '%';
    sample.style.background = strip(colours[0], edge, edge + 1) + ' top/100% 50% no-repeat,' + strip(colours[1], edge, edge + 1) + ' bottom/100% 50% no-repeat';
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
