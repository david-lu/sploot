import { el } from './panel';
import { isPresetSky, presetViews, SKIES } from './looks';
import { moveSkyStop, SKY_SIDES, SKY_STOP_GAP, SKY_STOP_LIMIT, type SkyGradients, type skyRamp } from './skyGradient';

type Ramp = ReturnType<typeof skyRamp>;

export function skyGradientPanel(into: HTMLElement, options: SkyGradients & { cloudPalette: string }, apply: () => void) {
  const editors = SKY_SIDES.map(side => {
    const name = side === 'skyToward' ? 'Toward the sun' : 'Away from the sun';
    const label = (control: HTMLElement, what: string, tip: string) => {
      control.setAttribute('aria-label', name + ' · ' + what);
      control.title = tip;
    };
    const button = (text: string, tip: string, click: () => void) => {
      const b = el('button', { type: 'button', onclick: click }, text);
      label(b, text, tip);
      return b;
    };
    let selected = 0, ramp: Ramp;
    const defaults = () => side === 'skyAway' && Object.hasOwn(SKIES, options.cloudPalette)
      ? presetViews(options.cloudPalette).skyAway : null;
    const reset = button('Reset', 'Restore this side of the sky for the current preset and sun height.', () => {
      options[side] = defaults();
      selected = 0;
      apply();
    });
    const bar = el('div', { className: 'band-ramp band-strip' });
    const keys = el('div', { className: 'band-handles' });
    const angle = el('input', { type: 'number', step: '1' });
    label(angle, 'Elevation in degrees', 'Angle above the horizon. The horizon and overhead stops stay at 0° and 90°.');
    angle.onchange = () => move(angle.valueAsNumber);
    const colour = el('input', { type: 'color' });
    label(colour, 'Stop colour', 'Pick a colour for the selected stop. This pins its colour as the sun moves.');
    colour.oninput = () => setColour(colour.value);
    const hex = el('input', { type: 'text', className: 'sky-hex', maxLength: 7, spellcheck: false });
    label(hex, 'Hex colour', 'Enter six hexadecimal digits, with or without #.');
    hex.onfocus = () => hex.select();
    hex.onkeydown = e => {
      if (e.key === 'Enter') hex.blur();
    };
    hex.onchange = () => {
      const value = hex.value.trim().replace(/^#/, '');
      if (/^[0-9a-f]{6}$/i.test(value)) setColour('#' + value.toLowerCase());
      else hex.value = ramp.swatches[selected];
    };
    const follow = el('input', { type: 'checkbox' });
    label(follow, 'Follow sun height', 'Use the preset colour as the sun rises and sets. Turn off to keep the current colour.');
    follow.onchange = () => setColour(follow.checked ? null : ramp.swatches[selected]);
    const add = button('+ Stop', 'Add a colour halfway across the widest gap.', () => {
      let gap = 0, centre = 0;
      ramp.stops.slice(1).forEach(({ angle }, i) => {
        const span = angle - ramp.stops[i].angle;
        if (span > gap) { gap = span; centre = angle - span / 2; }
      });
      insert(Math.round(centre));
    });
    const remove = button('Remove', 'Delete the selected interior stop.', drop);
    const card = el('div', { className: 'band-card sky-ramp' },
      el('div', { className: 'band-nav' }, el('strong', {}, name), reset),
      el('div', { className: 'band-caption' }, el('span', {}, 'Horizon 0°'), el('span', {}, 'Overhead 90°')),
      el('div', { className: 'band-rail' }, bar, keys),
      el('div', { className: 'sky-edit' }, el('label', {}, 'Elevation', el('span', { className: 'band-position' }, angle, '°')), add, remove),
      el('div', { className: 'sky-edit' }, el('label', {}, 'Colour', colour), hex, el('label', {}, follow, 'Follow sun')));
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', name + ' sky gradient');
    card.classList.add(side === 'skyToward' ? 'toward-only' : 'away-only');
    into.append(card);

    function commit() {
      options[side] = ramp.stops;
      apply();
    }
    function setColour(value: string | null) {
      ramp.stops[selected].colour = value;
      commit();
    }
    function move(deg: number) {
      const old = ramp.stops[selected].angle;
      moveSkyStop(ramp.stops, selected, deg);
      if (ramp.stops[selected].angle !== old) commit();
      else angle.valueAsNumber = old;
    }
    function select(i: number) {
      selected = i;
      showSelection();
    }
    function drop() {
      if (remove.disabled) return;
      ramp.stops.splice(selected, 1);
      selected--;
      commit();
    }
    function insert(deg: number) {
      const { stops } = ramp;
      const nearest = stops.reduce((best, s, i) =>
        Math.abs(s.angle - deg) < Math.abs(stops[best].angle - deg) ? i : best, 0);
      if (add.disabled || Math.abs(stops[nearest].angle - deg) < SKY_STOP_GAP) return select(nearest);
      selected = stops.findIndex(s => s.angle > deg);
      // Preserve the colour already under the pointer, including any hand edits.
      const value = options[side] ? ramp.sample(deg) : null;
      stops.splice(selected, 0, { angle: deg, source: deg, colour: value });
      commit();
    }
    bar.onclick = e => {
      const box = bar.getBoundingClientRect();
      insert(Math.round(90 * (e.clientX - box.left) / box.width));
    };

    function handle(i: number) {
      const key = el('button', { type: 'button', className: 'grad-key' });
      key.onclick = () => select(i);
      key.onpointerdown = e => {
        if (e.button !== 0) return;
        select(i);
        if (angle.disabled) return;
        const start = ramp.stops[i].angle, width = bar.getBoundingClientRect().width;
        key.setPointerCapture(e.pointerId);
        key.onpointermove = p => {
          if (key.hasPointerCapture(p.pointerId)) move(start + 90 * (p.clientX - e.clientX) / width);
        };
      };
      key.onlostpointercapture = () => { key.onpointermove = null; };
      key.onkeydown = e => {
        if (!['ArrowLeft', 'ArrowRight', 'Delete', 'Backspace'].includes(e.key)) return;
        e.preventDefault();
        select(i);
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') move(ramp.stops[i].angle + (e.key === 'ArrowLeft' ? -1 : 1));
        else { drop(); (keys.children[selected] as HTMLElement).focus(); }
      };
      return key;
    }
    function showSelection() {
      const { stops, swatches } = ramp, stop = stops[selected];
      stops.forEach((s, i) => {
        const key = keys.children[i] as HTMLButtonElement;
        key.style.left = s.angle / 90 * 100 + '%';
        key.style.background = swatches[i];
        key.classList.toggle('picked', i === selected);
        key.setAttribute('aria-pressed', String(i === selected));
        const fixed = i === 0 || i === stops.length - 1;
        key.style.cursor = fixed ? 'pointer' : 'ew-resize';
        label(key, 'Stop at ' + s.angle + '°', s.angle + '° · ' + swatches[i] +
          (fixed ? ' · Select to edit this endpoint.' : ' · Drag or use the arrow keys to move. Delete removes this stop.'));
      });
      remove.disabled = angle.disabled = selected === 0 || selected === stops.length - 1;
      angle.min = String(selected === 0 ? 0 : stops[selected - 1].angle + SKY_STOP_GAP);
      angle.max = String(selected === stops.length - 1 ? 90 : stops[selected + 1].angle - SKY_STOP_GAP);
      angle.valueAsNumber = stop.angle;
      colour.value = hex.value = swatches[selected];
      follow.checked = stop.colour === null;
    }
    return (next: Ramp) => {
      ramp = next;
      selected = Math.min(selected, ramp.stops.length - 1);
      reset.disabled = side === 'skyAway' ? isPresetSky(options.cloudPalette, options.skyAway) : !options.skyToward;
      add.disabled = ramp.stops.length >= SKY_STOP_LIMIT;
      bar.title = add.disabled ? 'Remove a stop to add another.' : 'Click to add a colour at this elevation.';
      bar.style.cursor = add.disabled ? 'pointer' : 'copy';
      bar.style.background = 'linear-gradient(to right,' + Array.from({ length: 91 }, (_, i) => ramp.sample(i)).join(',') + ')';
      // Preserve focus and pointer capture while moving a stop.
      if (keys.childElementCount !== ramp.stops.length) keys.replaceChildren(...ramp.stops.map((_, i) => handle(i)));
      showSelection();
    };
  });
  return (ramps: Record<typeof SKY_SIDES[number], Ramp>) => editors.forEach((sync, i) => sync(ramps[SKY_SIDES[i]]));
}
