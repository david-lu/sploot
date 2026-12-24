import { colorGradePresets, type ColorGradeEffect } from '../src';
import { el } from './brush-controls';
import { percent, scrubNumber } from './scrub-number';

const wheels = [
  { key: 'lift', name: 'Lift', tone: 'Shadows', min: -0.5, max: 0.5, neutral: 0, radius: 0.25 },
  { key: 'gamma', name: 'Gamma', tone: 'Midtones', min: 0.2, max: 5, neutral: 1, radius: 0.65 },
  { key: 'gain', name: 'Gain', tone: 'Highlights', min: 0, max: 4, neutral: 1, radius: 0.75 },
] as const;
const channels = [['r', 'Red'], ['g', 'Green'], ['b', 'Blue']] as const;
const decimal = (v: number) => v.toFixed(2);

export function colorGradeControls(grade: ColorGradeEffect, commit: () => void) {
  // Infer the name from the saved values. Bypass and Mix belong to the
  // card, so auditioning another look keeps both as the user set them.
  const neutral = colorGradePresets.Neutral();
  const signature = (g: ColorGradeEffect) => JSON.stringify([g.exposure, g.temperature, g.tint, g.contrast, g.saturation,
    g.palette ?? neutral.palette, g.paletteMix ?? 0,
    ...wheels.flatMap(({ key }) => channels.map(([ch]) => g[key][ch]))]);
  const names = Object.keys(colorGradePresets);
  const matches = new Map(names.map(name => [signature(colorGradePresets[name]()), name]));
  const select = el('select', { ariaLabel: 'Grade preset' },
    el('option', { value: '', textContent: 'Custom', disabled: true }),
    ...names.map(name => el('option', { value: name, textContent: name === 'Vivid' ? 'Vivid film' : name })));
  const syncName = () => { select.value = matches.get(signature(grade)) ?? ''; };
  const change = () => { syncName(); commit(); };
  const refresh: (() => void)[] = [];
  const choose = (name: string) => {
    Object.assign(grade, colorGradePresets[name](), { amount: grade.amount });
    refresh.forEach(show => show());
    change();
  };
  select.onchange = () => choose(select.value);
  const step = (dir: number, title: string) => el('button', {
    type: 'button', className: 'small-button', ariaLabel: title, title, textContent: dir < 0 ? '‹' : '›',
    onclick: () => {
      const i = names.indexOf(select.value);
      choose(names[((i < 0 ? 0 : i) + dir + names.length) % names.length]);
    },
  });
  syncName();
  const adjust = (key: 'exposure' | 'contrast' | 'saturation' | 'temperature' | 'tint' | 'paletteMix' | 'amount', label: string, title: string) => {
    const stops = key === 'exposure';
    const field = scrubNumber({
      label, min: stops ? -4 : key === 'amount' || key === 'paletteMix' ? 0 : -1, max: stops ? 4 : 1, step: 0.01, slider: true,
      value: grade[key] ?? 0, reset: key === 'amount' ? 1 : 0, ...(stops ? { format: decimal } : percent),
      onChange: v => { grade[key] = v; change(); },
    });
    refresh.push(() => field.set(grade[key] ?? 0));
    return el('label', { className: 'grade-adjust', title }, label, field.el);
  };

  const palette = el('div', { className: 'grade-palette' });
  for (const [i, tone] of ['Blacks', 'Shadows', 'Midtones', 'Highlights', 'Whites'].entries()) {
    const title = tone + ' palette colour';
    const swatch = el('input', { type: 'color', title, ariaLabel: title });
    const show = () => { swatch.value = (grade.palette ?? neutral.palette!)[i]; };
    swatch.oninput = () => {
      grade.palette ??= [...neutral.palette!];
      grade.palette[i] = swatch.value;
      change();
    };
    refresh.push(show);
    show();
    palette.append(swatch);
  }

  const discs = el('div', { className: 'grade-wheels' });
  const rgb = el('div', { className: 'grade-rgb' });
  for (const { key, name, tone, min, max, neutral, radius } of wheels) {
    let c = grade[key];
    const level = () => (c.r + c.g + c.b) / 3;
    const thumb = el('span', { className: 'grade-thumb' });
    const disc = el('div', {
      className: 'grade-wheel', tabIndex: 0, role: 'group', ariaLabel: name + ' color wheel',
      title: 'Drag toward a hue or use the arrow keys. Double-click or press Home to reset.',
    }, thumb);
    const master = scrubNumber({
      label: name, min, max, step: 0.01, value: level(), reset: neutral, format: decimal,
      onChange: v => {
        const change = v - level();
        for (const [ch] of channels) c[ch] = Math.min(max, Math.max(min, c[ch] + change));
        update();
      },
    });
    const fields = channels.map(([ch, color]) => scrubNumber({
      label: name + ' ' + color.toLowerCase(), min, max, step: 0.01, value: c[ch], reset: neutral, format: decimal,
      onChange: v => { c[ch] = v; update(); },
    }));
    discs.append(el('div', { className: 'grade-tone' },
      el('strong', { textContent: name }), el('span', { textContent: tone }), disc, master.el));
    rgb.append(el('div', {}, el('strong', { textContent: name }), ...fields.map(f => f.el)));

    // The three channel axes are 120° apart, with red at the top. The
    // wheel changes their differences while the master moves their mean.
    const point = () => {
      const x = (c.g - c.b) / Math.sqrt(3), y = level() - c.r;
      const scale = Math.max(radius, Math.hypot(x, y));
      return [x / scale, y / scale];
    };
    function show() {
      c = grade[key];
      const [x, y] = point();
      thumb.style.left = (50 + 46 * x) + '%';
      thumb.style.top = (50 + 46 * y) + '%';
      disc.setAttribute('aria-description', disc.title + ' RGB ' + [c.r, c.g, c.b].map(decimal).join(', '));
      master.set(level());
      channels.forEach(([ch], i) => fields[i].set(c[ch]));
    }
    function update() { show(); change(); }
    function move(x: number, y: number, base: number) {
      const scale = radius / Math.max(1, Math.hypot(x, y));
      const value = (v: number) => Math.min(max, Math.max(min, base + scale * v));
      c.r = value(-y);
      c.g = value((y + Math.sqrt(3) * x) / 2);
      c.b = value((y - Math.sqrt(3) * x) / 2);
      update();
    }
    let start: number = neutral;
    const drag = (ev: PointerEvent) => {
      const box = disc.getBoundingClientRect();
      move(((ev.clientX - box.left) / box.width - 0.5) / 0.46, ((ev.clientY - box.top) / box.height - 0.5) / 0.46, start);
    };
    disc.onpointerdown = ev => {
      if (ev.button !== 0 || !ev.isPrimary) return;
      ev.preventDefault();
      disc.focus({ preventScroll: true });
      disc.setPointerCapture(ev.pointerId);
      start = level();
      drag(ev);
    };
    disc.onpointermove = ev => { if (disc.hasPointerCapture(ev.pointerId)) drag(ev); };
    const reset = () => { c.r = c.g = c.b = neutral; update(); };
    disc.ondblclick = reset;
    disc.onkeydown = ev => {
      const [x, y] = point(), step = ev.shiftKey ? 0.1 : 0.02;
      switch (ev.key) {
        case 'ArrowLeft': move(x - step, y, level()); break;
        case 'ArrowRight': move(x + step, y, level()); break;
        case 'ArrowUp': move(x, y - step, level()); break;
        case 'ArrowDown': move(x, y + step, level()); break;
        case 'Home': reset(); break;
        default: return;
      }
      ev.preventDefault();
      ev.stopPropagation();
    };
    refresh.push(show);
    show();
  }
  return el('div', { className: 'grade-controls' },
    el('div', { className: 'grade-presets' }, select, step(-1, 'Previous grade preset'), step(1, 'Next grade preset')),
    palette,
    adjust('paletteMix', 'Palette', 'Blend in the five colours above, from shadows to highlights'),
    adjust('exposure', 'Exposure', 'Exposure in stops of light'),
    adjust('contrast', 'Contrast', 'Contrast around mid-grey'),
    adjust('saturation', 'Saturation', 'Set to −100% for black and white'),
    adjust('temperature', 'Temperature', 'Cool to warm'),
    adjust('tint', 'Tint', 'Green to magenta'),
    discs,
    el('details', { className: 'grade-channels' }, el('summary', { textContent: 'RGB channels' }), rgb),
    adjust('amount', 'Mix', 'Blend this grade with the picture before it'));
}
