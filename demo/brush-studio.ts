import { brushHeads, builtInBrushes, tipDefaults, type BrushMask, type BrushPreset, type BrushShape, type BrushTip } from '../src';
import { button, el } from './brush-controls';
import { imageTypes, readBrushFile } from './brush-import';
import { addBrushes, library, libraryReady, removeItem } from './brush-library';
import { brushName, livePreview, preview, unobserve } from './brush-picker';
import { sections, tipEditor } from './tip-editor';
import './brush-studio.css';

type Tip = Required<BrushTip>;
type Page = 'brushes' | 'settings' | 'dual' | 'head';
type Target = 'head' | 'texture' | 'abr';

function compact(t: Tip, shape: BrushShape): BrushTip | undefined {
  const defaults = tipDefaults(shape);
  const entries = Object.entries(t).filter(([key, value]) => value !== defaults[key as keyof Tip]);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function protectTexture(t: Tip): BrushTip {
  if (!t.protectTexture) return {};
  return Object.fromEntries(Object.entries(t).filter(([key]) => key.startsWith('texture') || key.startsWith('depth') || key === 'protectTexture'));
}

/** One editor per active rule. The settings are applied live and a copy
 * can be saved as a reusable brush without saving the entire scene look. */
export function openBrushStudio(initial: BrushShape, start: BrushTip | undefined, settings: boolean,
  change: (shape: BrushShape, tip?: BrushTip) => void, context: string, target?: Target | File[]) {
  let shape = initial, t = { ...tipDefaults(initial), ...start };
  let page: Page = settings ? 'settings' : 'brushes', section = 0;
  const hadLibrary = library.length > 0;
  let importing = false;
  const close = button('×', () => dialog.close(), 'studio-close');
  close.ariaLabel = 'Close brushes';
  const brushes = button('Brushes', () => show('brushes'));
  const settingsButton = button('Brush Settings', () => show('settings'));
  const tabs = el('div', { className: 'studio-tabs' }, brushes, settingsButton);
  const header = el('div', { className: 'studio-head' }, tabs, el('span', { textContent: context }), close);
  const content = el('div', { className: 'studio-content' });
  const status = el('div', { className: 'studio-status', role: 'status' });
  const image = el('img', { className: 'studio-preview', alt: 'Live brush tip and stroke preview' });
  const title = el('strong');
  const save = button('Save as brush…', saveAs, 'studio-save');
  const reset = button('Reset', () => {
    const selected = library.flatMap(e => 'brush' in e ? [e.brush] : []).find(b => b.name === t.brushName && b.shape === shape);
    const preset = selected ?? builtInBrushes.find(b => b.name === t.brushName && b.shape === shape);
    t = { ...tipDefaults(shape), ...preset?.tip, head: t.head, brushName: t.brushName };
    update();
    render();
  });
  reset.title = 'Reset this brush to its saved settings';
  const footer = el('div', { className: 'studio-foot' }, title, reset, save);
  const dialog = el('dialog', { className: 'brush-studio', ariaLabel: 'Brushes and brush settings' }, header, content, status, image, footer);
  const tell = (message = '') => {
    status.textContent = message;
    status.title = message;
  };
  function update(apply = true) {
    if (apply) change(shape, compact(t, shape));
    title.textContent = brushName(shape, t);
    title.title = title.textContent;
    livePreview(image, shape, { ...t });
  }
  function edit(patch: BrushTip, rebuild = false) {
    Object.assign(t, patch);
    update();
    if (rebuild) {
      const top = content.querySelector('.brush-fields')?.scrollTop ?? 0;
      render();
      content.querySelector('.brush-fields')?.scrollTo(0, top);
    }
  }

  function switchTip(next: BrushShape) {
    // Keep paint and rule adjustments. A fresh pencil head starts
    // with the splat's shape and opacity.
    const settings = compact(t, shape);
    if (next === 'pencil' && settings) {
      delete settings.bend;
      delete settings.angleJitter;
      delete settings.sampleShape;
      delete settings.sampleOpacity;
      delete settings.sampleShapeParts;
      delete settings.sampleShapeJitter;
      delete settings.sampleOpacityJitter;
    }
    return { ...tipDefaults(next), ...settings };
  }
  function pick(b: BrushPreset) {
    if (page === 'dual') {
      edit({ dualBrush: true, dualShape: b.shape, dualHead: b.tip?.head ?? null, dualAngle: b.tip?.angle ?? 0,
        dualHardness: b.tip?.hardness ?? 1, dualRoundness: b.tip?.roundness ?? 1 });
      show('settings');
      return;
    }
    if (page === 'head') {
      t = switchTip(b.shape);
      shape = b.shape;
      edit({ head: b.tip?.head ?? null, brushName: b.name, hardness: b.tip?.hardness ?? 1 });
      show('settings');
      return;
    }
    const builtIn = builtInBrushes.includes(b);
    // A stock head keeps the current paint and per-rule adjustments.
    // A library preset carries its own brush settings.
    const keep = builtIn && b.shape !== 'stamp' && shape !== 'stamp' && !t.brushName;
    const tip = keep ? switchTip(b.shape) : { ...tipDefaults(b.shape), ...b.tip, ...protectTexture(t) };
    // The pencil already has its own grain. A carried-over halftone
    // (e.g. Impressionist's charcoal) would punch out the fine edge.
    if (keep && b.shape === 'pencil' && !tip.protectTexture) tip.texture = 'none';
    if (keep && b.tip?.texture && tip.texture === 'none' && !tip.protectTexture) tip.texture = b.tip.texture;
    shape = b.shape;
    t = { ...tip, brushName: builtIn && shape !== 'stamp' ? '' : b.name };
    update();
    for (const tile of content.querySelectorAll<HTMLButtonElement>('.brush-tile')) {
      tile.ariaPressed = String(tile.title === b.name);
    }
  }

  function show(next: Page) {
    page = next;
    tell();
    render();
  }
  async function remove(item: BrushPreset | BrushMask) {
    if (!confirm('Remove “' + item.name + '” from this browser? Saved looks keep their copy.')) return;
    try {
      await removeItem(item);
      if (t.textureMap?.png && 'png' in item && t.textureMap.png === item.png) edit({ textureMap: null, texture: 'none' });
      render();
    } catch { tell('Could not remove this item.'); }
  }
  function saveAs() {
    const name = el('input', { type: 'text', maxLength: 100, value: title.textContent + ' copy', ariaLabel: 'Brush name' });
    const cancel = button('Cancel', done);
    const submit = el('button', { type: 'submit', className: 'studio-save', textContent: 'Save' });
    const form = el('form', { className: 'studio-foot' }, name, cancel, submit);
    function done() { form.replaceWith(footer); }
    form.onsubmit = async e => {
      e.preventDefault();
      const label = name.value.trim();
      if (!label || builtInBrushes.some(b => b.name === label) || library.some(e => 'brush' in e && e.brush.name === label)) {
        tell('Choose a unique brush name.'); return;
      }
      const preset: BrushPreset = { name: label, group: 'My brushes', shape, tip: compact({ ...t, brushName: label }, shape) };
      submit.disabled = true;
      const stored = await addBrushes({ brushes: [preset], textures: [] }).catch(() => false);
      done();
      edit({ brushName: label });
      show('brushes');
      tell(stored ? 'Saved in My brushes.' : 'Storage unavailable. This brush will last until reload.');
    };
    footer.replaceWith(form);
    name.focus();
    name.select();
  }

  const input = el('input', { type: 'file', multiple: true, hidden: true });
  dialog.append(input);
  function browse(kind: Target) {
    input.accept = kind === 'abr' ? '.abr' : imageTypes;
    input.onchange = () => {
      const files = [...input.files ?? []];
      input.value = '';
      if (files.length) void load(files, kind);
    };
    input.click();
  }
  async function load(files: File[], kind: Target) {
    if (importing) return;
    importing = true;
    dialog.ariaBusy = 'true';
    const batch = { brushes: [] as BrushPreset[], textures: [] as BrushMask[] };
    const notes = new Set<string>();
    try {
      for (const file of files) {
        tell('Importing ' + file.name + '…');
        try {
          const result = await readBrushFile(file, kind === 'texture');
          batch.brushes.push(...result.brushes);
          batch.textures.push(...result.textures);
          result.notes.forEach(note => notes.add(note));
        } catch (e) { notes.add(file.name + ' — ' + (e instanceof Error ? e.message : 'Import failed')); }
      }
      const count = batch.brushes.length + batch.textures.length;
      if (count) {
        const kept = await addBrushes(batch).catch(() => false);
        if (!kept) notes.add('Storage unavailable. These items will last until reload.');
        if (!dialog.open) return;
        if (batch.brushes.length) {
          if (page === 'settings') page = sections[section][0] === 'Dual Brush' ? 'dual' : 'brushes';
          pick(batch.brushes[0]);
        } else {
          edit({ texture: 'custom', textureEnabled: true, textureMap: batch.textures[0],
            textureMode: 'multiply', textureAngle: 0, textureScale: 1, textureDepth: 1 });
          page = 'settings';
          section = sections.findIndex(([name]) => name === 'Texture');
        }
        render();
      }
      tell([count ? 'Imported ' + count + (count === 1 ? ' item.' : ' items.') : '', ...notes].join(' ').trim());
    } finally {
      importing = false;
      dialog.ariaBusy = 'false';
    }
  }
  function renderBrushes() {
    const secondary = page === 'dual', heads = secondary || page === 'head';
    const search = el('input', { type: 'search', className: 'preset-search', placeholder: secondary ? 'Choose a second tip…' : heads ? 'Choose a tip…' : 'Search brushes…', ariaLabel: 'Search brushes' });
    const tools = el('div', { className: 'brush-tools' }, search,
      button('+ Tip', () => browse('head')), button('+ Texture', () => browse('texture')), button('Import ABR', () => browse('abr')));
    const list = el('div', { className: 'studio-list' });
    function filter() {
      unobserve(list);
      list.replaceChildren();
      const groups = new Map<string, HTMLElement>();
      const custom = library.flatMap(e => 'brush' in e ? [e.brush] : []);
      for (const b of [...custom, ...builtInBrushes]) {
        if (heads && brushHeads[b.shape].group === 'Utility') continue;
        if (!search.value.toLowerCase().split(/\s+/).every(w => (b.group + ' ' + b.name + ' ' + b.shape).toLowerCase().includes(w))) continue;
        let grid = groups.get(b.group);
        if (!grid) {
          grid = el('div', { className: 'studio-grid' });
          groups.set(b.group, grid);
          list.append(el('div', { className: 'studio-label', textContent: b.group }), grid);
        }
        const tile = button('', () => pick(b), 'brush-tile');
        tile.append(preview(b), el('span', { textContent: b.name }));
        tile.title = b.name;
        tile.ariaPressed = String(secondary ? b.shape === t.dualShape && b.tip?.head?.png === t.dualHead?.png &&
          (b.shape !== 'stamp' || t.dualHead !== null || (b.tip?.hardness ?? 1) === t.dualHardness) :
          b.shape === shape && b.name === brushName(shape, t));
        const wrap = el('div', { className: 'studio-tile' }, tile);
        if (!builtInBrushes.includes(b)) {
          const del = button('×', () => void remove(b), 'studio-remove');
          del.ariaLabel = 'Remove ' + b.name;
          wrap.append(del);
        }
        grid.append(wrap);
      }
      if (!list.childElementCount) list.append(el('p', { className: 'brush-note', textContent: 'No brushes match this search.' }));
    }
    list.onkeydown = e => {
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -2, ArrowDown: 2 }[e.key];
      if (!step || !(e.target instanceof HTMLButtonElement) || !e.target.matches('.brush-tile')) return;
      e.preventDefault();
      const tiles = [...list.querySelectorAll<HTMLButtonElement>('.brush-tile')];
      const i = tiles.indexOf(e.target) + step;
      if (i < 0) search.focus();
      else tiles[i]?.focus();
    };
    search.oninput = filter;
    search.onkeydown = e => {
      if (e.key === 'Enter') list.querySelector<HTMLButtonElement>('.brush-tile')?.click();
      if (e.key === 'ArrowDown') list.querySelector<HTMLButtonElement>('.brush-tile')?.focus();
    };
    filter();
    content.append(tools, list);
    // When opening partway down the library, start at the group heading
    // whenever it and the selection fit together.
    const active = list.querySelector('.brush-tile[aria-pressed=true]');
    if (active && active.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom) {
      active.closest('.studio-grid')?.previousElementSibling?.scrollIntoView({ block: 'start' });
      active.scrollIntoView({ block: 'nearest' });
    }
    if (heads) tell(secondary ? 'Select a second tip to mask the first.' : 'Choose a tip to keep your other settings.');
    else if (!status.textContent) tell('Drop an ABR or image here. Use a transparent tip or dark ink on white.');
    if (innerWidth > 640) search.focus();
  }
  function renderSettings() {
    const nav = el('div', { className: 'studio-nav' });
    sections.forEach(([name, key], index) => {
      const activate = () => {
        section = index;
        if (key && !t[key]) edit({ [key]: true });
        if (key === 'textureEnabled' && t.texture === 'none') edit({ texture: 'dots' });
        render();
      };
      const select = button(name, activate, 'studio-section');
      select.ariaPressed = String(index === section);
      const group = el('div', { className: 'studio-group' });
      if (key) {
        const on = t[key] && (key !== 'textureEnabled' || t.texture !== 'none');
        const box = el('input', { type: 'checkbox', checked: on, ariaLabel: 'Enable ' + name });
        box.onchange = () => {
          if (box.checked) activate();
          else edit({ [key]: false }, true);
        };
        group.append(box);
      }
      group.append(select);
      nav.append(group);
    });
    const fields = tipEditor({ shape, tip: t, section, edit, choose: dual => show(dual ? 'dual' : 'head'),
      importTexture: () => browse('texture'), remove });
    const key = sections[section][1];
    if (key && !t[key]) fields.inert = true;
    content.append(nav, fields);
    nav.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
    fields.querySelector('.swatch.on')?.scrollIntoView({ block: 'nearest' });
    tell('Drag a value or click to type. Alt-click resets it.');
  }
  function render() {
    unobserve(content);
    content.replaceChildren();
    const editing = page === 'settings';
    settingsButton.ariaPressed = String(editing);
    brushes.ariaPressed = String(!editing);
    content.classList.toggle('editing', editing);
    if (editing) renderSettings();
    else renderBrushes();
  }
  dialog.ondragover = e => {
    e.preventDefault();
    dialog.classList.add('dropping');
  };
  dialog.ondragleave = () => dialog.classList.remove('dropping');
  dialog.ondrop = e => {
    e.preventDefault();
    dialog.classList.remove('dropping');
    if (e.dataTransfer?.files.length) void load([...e.dataTransfer.files], page === 'settings' && sections[section][0] === 'Texture' ? 'texture' : 'head');
  };
  dialog.onkeydown = e => e.stopPropagation();
  dialog.onclose = () => { unobserve(dialog); dialog.remove(); };
  dialog.onpointerdown = e => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  };
  document.body.append(dialog);
  dialog.showModal();
  update(false);
  render();
  if (Array.isArray(target)) void load(target, 'abr');
  else if (target) browse(target);
  void libraryReady.then(() => {
    if (!hadLibrary && dialog.open && library.length && !importing && !content.querySelector('input:focus:not([type=search])')) render();
  });
  return dialog;
}
