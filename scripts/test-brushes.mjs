// npm run test:brushes after npx playwright install chromium.
// Uses an ephemeral local server and generated masks/ABRs, no remote scene.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const u16 = n => [n >> 8, n & 255];
const u32 = n => [...u16(n >>> 16), ...u16(n & 65535)];
const square = [...u32(0), ...u32(0), ...u32(4), ...u32(4), ...u16(8)];
const alpha = [255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255];
function legacy() {
  const block = (type, data) => [...u16(type), ...u32(data.length), ...data];
  const name = [...'L tip\0'].flatMap(c => u16(c.charCodeAt(0)));
  const sampled = [...u32(0), ...u16(25), ...u32(name.length / 2), ...name, ...Array(9).fill(0), ...square, 0, ...alpha];
  const computed = [...u32(0), ...[40, 50, 75, 30, 60].flatMap(u16)];
  return Buffer.from([...u16(2), ...u16(2), ...block(2, sampled), ...block(1, computed)]);
}
function modern() {
  const data = [1, 65, ...Array(264).fill(0), ...square, 1, ...Array(4).fill(u16(5)).flat(),
    ...Array.from({ length: 4 }, (_, i) => [3, ...alpha.slice(i * 4, i * 4 + 4)]).flat()];
  const block = [...u32(data.length), ...data];
  while (block.length % 4) block.push(0);
  return Buffer.from([...u16(10), ...u16(2), ...Buffer.from('8BIMsamp'), ...u32(block.length), ...block]);
}
const server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, optimizeDeps: { entries: ['index.html'] } });
await server.listen();
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const errors = [];
  page.setDefaultTimeout(25000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', msg => {
    if (msg.type() === 'error' || /INVALID_|GL_INVALID|shader compile/.test(msg.text())) errors.push(msg.text());
  });
  const splat = Buffer.alloc(32);
  [0.18, 0.06, 0.01].forEach((v, i) => splat.writeFloatLE(v, 12 + 4 * i));
  splat.set([20, 40, 80, 255, 255, 128, 128, 128], 24);
  await page.route('**/sample.splat', route => route.fulfill({ contentType: 'application/octet-stream', body: splat }));
  const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/?url=/sample.splat&up=y';
  await page.goto(url);
  await page.addStyleTag({ content: '#stage { width:220px; height:160px }' });
  // Every preset restores the same colour treatment. End on Impressionist
  // for the stock brush switching checks below.
  const builtIns = await page.evaluate(async () => Object.keys((await import('/src/index.ts')).brushPresets));
  assert.ok(builtIns.includes('mixed') && builtIns.includes('impressionist'));
  assert.ok(builtIns.includes('ponyo'));
  for (const id of [...builtIns.filter(id => id !== 'impressionist'), 'impressionist']) {
    await page.evaluate(() => window.viewer.setEffects(null));
    await page.locator('.preset-button').click();
    await page.getByLabel('Search presets', { exact: true }).fill(id);
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.viewer.effects), [
      { type: 'hueSaturation', range: null, hue: 0, saturation: 0.3, lightness: 0.12 },
      { type: 'hueSaturation', range: { center: 240, width: 15, fade: 30 }, hue: 0, saturation: -0.12, lightness: 0.23 },
    ], id);
    if (id === 'ponyo') {
      const brush = await page.evaluate(() => window.viewer.brush);
      assert.equal(brush.shape, 'pencil');
      assert.ok(brush.tip.detail && brush.tip.roughness && brush.tip.dryness);
      assert.ok(brush.rules.some(rule => rule.brush === 'scratch'));
      assert.deepEqual(brush.rules[0], { brush: 'none', when: [{ on: 'opacity', op: '<', value: 0.12 }] });
      assert.deepEqual(brush.rules[1].when, [{ on: 'opacity', op: '<', value: 0.4 }]);
      for (const tip of [brush.tip, ...brush.rules.slice(1).map(rule => rule.tip)]) {
        assert.equal(tip.sampleShapeParts?.angle?.amount ?? tip.sampleShape, 1);
        assert.equal(tip.sampleShapeParts?.position?.amount ?? tip.sampleShape, 1);
        assert.equal(tip.angleJitter, 0);
      }
    }
    if (id === 'mixed') {
      const brush = await page.evaluate(() => window.viewer.brush);
      assert.equal(brush.shape, 'oil');
      assert.deepEqual(brush.tip, {
        brushName: 'Oil', size: 0.6, minimumRoundness: 0.23, width: 0.66, angle: 162, sizeJitter: 0, angleJitter: 0,
        sampleOpacity: 0.15, sampleShape: 1, sampleShapeParts: { length: { amount: 1.037 }, width: { amount: 0.183 } },
        texture: 'charcoal', textureMode: 'multiply', textureScale: 1.34,
      });
      assert.deepEqual(brush.rules.map(r => [r.brush, r.when[0].value]), [['none', 0.2], ['watercolor', 0.4], ['dry', 2.5]]);
      assert.deepEqual(brush.rules[1].tip, {
        sampleColor: 0.39, sampleOpacity: 0.38, sampleShapeJitter: 0.7,
        sampleShapeParts: { position: { jitter: 1 }, straightness: { jitter: 1 }, angle: { jitter: 1 } },
        texture: 'charcoal', textureMode: 'and',
      });
      assert.equal(brush.rules[2].tip.sampleShapeParts.width.amount, 0.769);
    }
  }
  const dialog = page.locator('.brush-studio');
  const choose = async (name, buffer) => {
    await dialog.locator('input[type=file]').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
    await page.waitForFunction(() => document.querySelector('dialog.brush-studio').ariaBusy === 'false');
    const result = await dialog.getByRole('status').innerText();
    console.log(name, result);
    return result;
  };
  const state = () => page.evaluate(() => window.viewer.brush);
  await page.locator('.otherwise .brush-pick').click();
  assert.equal(await dialog.locator('.brush-tile').count(), 20);
  const gaussianControls = () => dialog.getByRole('button', { name: 'From Gaussians', exact: true }).click();
  const slider = name => dialog.getByRole('spinbutton', { name, exact: true });
  const pencil = dialog.locator('.brush-tile[title="Pencil head"]');
  await pencil.click();
  const head = await pencil.locator('img[src]').evaluate(async img => {
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    const ctx = new OffscreenCanvas(w, h).getContext('2d');
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    let left = w, right = 0, top = h, bottom = 0, ink = 0;
    for (let x = 0; x < w * 0.29; x++) {
      for (let y = 0; y < h; y++) if (data[(y * w + x) * 4] < 200) {
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
        ink++;
      }
    }
    return { aspect: (right - left) / (bottom - top), ink };
  });
  assert.ok(head.ink > 400 && Math.abs(head.aspect - 1) < 0.2, JSON.stringify(head));
  assert.equal((await state()).tip.texture ?? 'none', 'none');
  await dialog.getByRole('button', { name: 'Brush Settings', exact: true }).click();
  await gaussianControls();
  // Switching stock heads preserves Impressionist's color mix.
  assert.deepEqual(await Promise.all(['Color', 'Opacity', 'Shape'].map(s => slider(s).inputValue())), ['37%', '100%', '100%']);
  await slider('Shape').press('ArrowDown');
  assert.equal((await state()).tip.sampleShape, 0.99);
  assert.equal(await slider('Opacity').inputValue(), '100%');
  await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
  assert.equal(await slider('Shape').inputValue(), '100%');
  for (const name of ['Width', 'Length']) {
    await slider(name).fill('200%');
    await slider(name).press('Enter');
    await slider(name).press('ArrowUp');
    assert.equal(await slider(name).inputValue(), '200%');
    assert.equal(await slider(name + ' jitter').getAttribute('aria-valuemax'), '1');
  }
  assert.deepEqual((await state()).tip.sampleShapeParts, { width: { amount: 2 }, length: { amount: 2 } });
  assert.equal(await slider('Angle').getAttribute('aria-valuemax'), '1');
  await dialog.getByRole('button', { name: 'Reset parts to Shape' }).click();
  assert.equal(await slider('Length').inputValue(), '100%');
  assert.equal(await slider('Width').inputValue(), '100%');
  await dialog.getByRole('button', { name: 'Brushes', exact: true }).click();
  await dialog.getByText('Import ABR', { exact: true }).click();
  assert.match(await choose('library.abr', legacy()), /Imported 2/);
  const first = await state();
  assert.equal(first.tip.head.width, 4);
  assert.equal(first.tip.brushName, 'L tip');
  assert.equal(first.tip.spacing, 0.25);
  await dialog.getByText('library 2', { exact: true }).click();
  assert.equal((await state()).tip.hardness, 0.6);
  assert.match(await choose('pack.abr', modern()), /Imported 1/);
  assert.equal((await state()).tip.head.png, first.tip.head.png);
  assert.match(await choose('bad.abr', Buffer.from('no')), /ABR/);
  assert.equal((await state()).tip.head.png, first.tip.head.png);
  const png = async transparent => Buffer.from(await page.evaluate(transparent => {
    const canvas = document.createElement('canvas');
    canvas.width = 80; canvas.height = 80;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    if (!transparent) ctx.fillRect(0, 0, 80, 80);
    ctx.fillStyle = transparent ? 'white' : 'black';
    ctx.fillRect(0, 0, 40, 80);
    return canvas.toDataURL().split(',')[1];
  }, transparent), 'base64');
  await dialog.getByText('+ Tip', { exact: true }).click();
  assert.match(await choose('Half.png', await png(true)), /Imported 1/);
  const half = (await state()).tip.head;
  assert.equal(half.width, 80);
  assert.match(await choose('Half.png', await png(true)), /Imported 1/);
  assert.equal((await state()).tip.brushName, 'Half (2)');
  assert.equal(await dialog.locator('.brush-tile[aria-pressed=true]').count(), 1);
  assert.match(await choose('Scan.png', await png(false)), /Imported 1/);
  assert.equal((await state()).tip.head.png, half.png);
  await dialog.getByText('+ Texture', { exact: true }).click();
  assert.match(await choose('Stripes.png', await png(false)), /Imported 1/);
  const textured = await state();
  assert.equal(textured.tip.texture, 'custom');
  assert.equal(textured.tip.textureMap.name, 'Stripes');
  await dialog.getByLabel('Invert', { exact: true }).check();
  await dialog.getByRole('button', { name: 'Scattering', exact: true }).click();
  await dialog.getByLabel('Count', { exact: true }).press('ArrowUp');
  assert.equal((await state()).tip.count, 2);
  await dialog.getByRole('button', { name: 'Dual Brush', exact: true }).click();
  await dialog.locator('.brush-change').click();
  await dialog.getByText('L tip', { exact: true }).first().click();
  assert.equal((await state()).tip.dualHead.width, 4);
  await gaussianControls();
  for (const name of ['Color', 'Opacity', 'Shape']) await slider(name).press('ArrowUp');
  const tip = (await state()).tip;
  assert.deepEqual([tip.sampleColor, tip.sampleOpacity, tip.sampleShape], [0.71, 0.01, 0.01]);
  await dialog.getByText('Save as brush…').click();
  await dialog.getByLabel('Brush name').fill('Test brush');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await dialog.locator('.brush-tile[title="Test brush"]').waitFor();
  await page.keyboard.press('Escape');
  console.log('Brush saved');
  // Each amount survives switching units. Export a mix of the two spaces.
  const space = label => page.getByRole('radiogroup', { name: label + ' space' });
  const amount = label => page.locator('.animation').getByRole('spinbutton', { name: label, exact: true });
  for (const label of ['Turn', 'Move', 'Size']) {
    assert.equal(await amount(label).inputValue(), '±0.4 px');
    await amount(label).press('ArrowUp');
    await space(label).getByText('Object').click();
    assert.equal(await amount(label).inputValue(), { Turn: '±1°', Move: '±4%', Size: '±2%' }[label]);
    await amount(label).press('ArrowUp');
    await space(label).getByText('Object').press('ArrowLeft');
    assert.equal(await amount(label).inputValue(), '±0.5 px');
  }
  await space('Move').getByText('Object').click();
  assert.equal(await amount('Move').inputValue(), '±5%');
  const animation = await page.evaluate(() => window.viewer.animation);
  assert.deepEqual([animation.turnBy, animation.moveBy, animation.sizeBy], ['screen', 'object', 'screen']);

  // Grade presets affect one card and keep its Mix. Check that custom
  // wheel values also survive settings export and import.
  const getEffects = () => page.evaluate(() => window.viewer.effects);
  const beforeGrade = await getEffects();
  await page.locator('summary').filter({ hasText: /^Effects/ }).first().click();
  // The default preset should be recoverable without stacking extra cards.
  const stacks = page.getByRole('button', { name: 'Effect presets', exact: true });
  assert.equal(await stacks.textContent(), 'Vivid');
  await stacks.click();
  const menu = page.locator('.menu-pop');
  await menu.locator('.effect-preview').evaluateAll(images => Promise.all(images.map(img => img.decode())));
  assert.match(await menu.getByRole('option', { selected: true }).textContent(), /^Vivid/);
  await menu.getByRole('option', { name: /Warm film/ }).click();
  assert.equal((await getEffects()).at(-1).type, 'colorGrade');
  await stacks.click();
  await menu.getByRole('option', { name: /Vivid/ }).click();
  assert.deepEqual(await getEffects(), beforeGrade);

  await page.getByRole('button', { name: '+ Add effect', exact: true }).click();
  await page.getByPlaceholder('Search effects…').fill('color grading');
  await page.keyboard.press('Enter');
  const card = page.locator('.fx').filter({ hasText: 'Color grading' });
  const gradePreset = card.getByRole('combobox', { name: 'Grade preset' });
  const mix = card.getByRole('spinbutton', { name: 'Mix' });
  assert.equal(await gradePreset.inputValue(), 'Neutral');
  await mix.fill('40%');
  await mix.press('Enter');
  const palette = card.getByRole('spinbutton', { name: 'Palette', exact: true });
  const midtone = card.getByLabel('Midtones palette colour');
  await gradePreset.selectOption('Cyanotype');
  assert.equal(await palette.inputValue(), '100%');
  await gradePreset.selectOption('Neutral');
  assert.equal(await palette.inputValue(), '0%');
  assert.equal(await midtone.inputValue(), '#808080');
  await gradePreset.selectOption('Teal & orange');
  await card.getByRole('button', { name: 'Next grade preset' }).click();
  assert.equal(await gradePreset.inputValue(), 'Cool dusk');
  await card.getByRole('button', { name: 'Previous grade preset' }).click();
  assert.equal(await gradePreset.inputValue(), 'Teal & orange');
  assert.equal(await mix.inputValue(), '40%');
  await midtone.fill('#987650');
  assert.equal(await gradePreset.inputValue(), '');
  await palette.fill('35%');
  await palette.press('Enter');
  const originalLift = await page.evaluate(async () => (await import('/src/index.ts')).colorGradePresets['Teal & orange']().lift.r);
  await card.getByLabel('Lift color wheel').press('ArrowUp');
  assert.equal(await gradePreset.inputValue(), '');
  await card.getByText('RGB channels').click();
  const gamma = card.getByRole('spinbutton', { name: 'Gamma red' });
  await gamma.fill('1.12');
  await gamma.press('Enter');
  await page.waitForFunction(() => window.viewer.effects.at(-1)?.gamma?.r === 1.12);
  const withGrade = await getEffects();
  assert.deepEqual(withGrade.slice(0, -1), beforeGrade);
  assert.ok(withGrade.at(-1).lift.r > originalLift);
  assert.equal(withGrade.at(-1).paletteMix, 0.35);
  assert.equal(withGrade.at(-1).palette[2], '#987650');
  assert.equal(withGrade.at(-1).amount, 0.4);
  const gradeChecks = await page.evaluate(async () => {
    const { bakeEffectsLUT, colorGradePresets, effect, isIdentity } = await import('/src/index.ts');
    const lut = grade => bakeEffectsLUT([grade], 5);
    const grey = lut(colorGradePresets['Black & white']());
    const neutral = lut(colorGradePresets.Neutral());
    const warm = lut(colorGradePresets['Golden hour']());
    const mid = (5 ** 3 - 1) * 2;
    const print = colorGradePresets.Cyanotype();
    const old = colorGradePresets.Neutral();
    delete old.palette;
    delete old.paletteMix;
    return {
      palette: Array.from(lut(print).slice(mid, mid + 3)),
      active: !isIdentity([print]), legacy: isIdentity([old]) && lut(old).every((v, i) => v === neutral[i]),
      monochrome: grey.every((v, i) => i % 4 === 3 || v === grey[i - i % 4]),
      warm: warm[mid] > warm[mid + 2], neutral: isIdentity([colorGradePresets.Neutral()]),
      bypass: isIdentity([effect('colorGrade', { amount: 0, exposure: 1 })]),
      grey: neutral[mid], oneStop: lut(effect('colorGrade', { exposure: 1 }))[mid],
    };
  });
  assert.deepEqual(gradeChecks, {
    palette: [0x19, 0x60, 0x99], active: true, legacy: true,
    monochrome: true, warm: true, neutral: true, bypass: true, grey: 128, oneStop: 175,
  });
  await page.getByRole('button', { name: '+ Add effect', exact: true }).click();
  await page.getByPlaceholder('Search effects…').fill('surface blur');
  await page.keyboard.press('Enter');
  const blur = page.locator('.fx').filter({ hasText: 'Surface blur' });
  for (const [name, value] of [['Radius', '6.5 px'], ['Threshold', '52'], ['Strength', '75%']]) {
    const field = blur.getByRole('spinbutton', { name });
    await field.fill(value);
    await field.press('Enter');
  }
  await page.waitForFunction(() => window.viewer.effects.at(-1)?.strength === 0.75);
  const withBlur = [...withGrade, { type: 'surfaceBlur', radius: 6.5, threshold: 52, strength: 0.75 }];
  assert.deepEqual(await getEffects(), withBlur);
  const download = page.waitForEvent('download');
  await page.getByText('Export settings', { exact: true }).click();
  const path = await (await download).path();
  const saved = await state();
  await page.reload();
  await page.addStyleTag({ content: '#stage { width:220px; height:160px }' });
  await page.getByText('+ Add rule', { exact: true }).click();
  await page.locator('.rules .brush-pick').first().click();
  await dialog.locator('.brush-tile[title="Test brush"]').click();
  console.log('Reopened brush on rule');
  const rule = (await state()).rules[0];
  assert.deepEqual(rule.tip, saved.tip);
  assert.equal((await state()).shape, 'splatter');
  await page.setViewportSize({ width: 360, height: 650 });
  await dialog.getByText('Brush Settings', { exact: true }).click();
  for (const section of await dialog.locator('.studio-section').allTextContents()) {
    await dialog.getByRole('button', { name: section, exact: true }).click();
    assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth && d.querySelector('.brush-fields').scrollWidth <= d.querySelector('.brush-fields').clientWidth), section);
  }
  await dialog.locator('.studio-close').click();
  // Build (random AND (angle OR angle) AND size), then move the size
  // block in and out and check that the enclosing rule keeps its tip.
  const editedTip = (await state()).rules[0].tip;
  const stack = page.locator('.rule > .cond-stack').first();
  const when = async () => (await state()).rules[0].when;
  await stack.locator('select').first().selectOption('random');
  await stack.locator(':scope > .cond-add .add-group').click();
  await stack.locator(':scope > .cond-add .add-test').click();
  await stack.locator('select').last().selectOption('screenSize');
  assert.equal(await stack.getByLabel('screen size').inputValue(), '20px');
  assert.equal(await stack.locator('.cond-group').getByLabel('screen angle').first().inputValue(), '15°');
  await stack.getByText('OR', { exact: true }).click();
  assert.ok(!(await when())[1].when[1].or);
  await stack.locator('.cond-group .cond button.cond-join').click();
  assert.equal((await when())[1].when[1].or, true);
  await stack.locator(':scope > .cond-add .wrap-group').click();
  const grouped = await when();
  assert.deepEqual(grouped[0].when.map(c => c.on), ['random', 'group', 'screenSize']);
  assert.ok(await stack.evaluate(s => [...s.querySelectorAll('.cond-block')].every(b => b.scrollWidth <= b.clientWidth)));
  const groupExport = page.waitForEvent('download');
  await page.getByText('Export settings', { exact: true }).click();
  const groupPath = await (await groupExport).path();
  await stack.locator('.ungroup').first().click();
  await stack.scrollIntoViewIfNeeded();
  await stack.locator('.block-grip').last().dragTo(stack.locator('.cond-group .cond-add'));
  assert.equal((await when())[1].when[2].on, 'screenSize');
  await stack.locator('.block-grip').last().press('ArrowLeft');
  assert.deepEqual(await when(), grouped[0].when);
  await page.evaluate(() => viewer.controls.set({ target: [0,0,0], yaw: 0, pitch: 0, distance: 1 }));
  await page.waitForFunction(() => document.querySelector('.rule-share').textContent === '100%');
  await page.evaluate(() => viewer.controls.set({ distance: 100 }));
  await page.waitForFunction(() => document.querySelector('.rule-share').textContent === '0%');
  assert.deepEqual((await state()).rules[0].tip, editedTip);
  await page.locator('.settings-file input[type=file]').first().setInputFiles(groupPath);
  await page.waitForFunction(() => viewer.brush.rules[0]?.when?.[0].on === 'group');
  assert.deepEqual(await when(), JSON.parse(JSON.stringify(grouped)));
  await page.locator('.settings-file input[type=file]').first().setInputFiles(path);
  await page.waitForFunction(() => window.viewer.brush.tip?.brushName === 'Test brush');
  assert.deepEqual(await state(), saved);
  assert.deepEqual(await getEffects(), withBlur);
  assert.deepEqual(await page.evaluate(() => window.viewer.animation), animation);
  assert.equal(await amount('Move').inputValue(), '±5%');

  const shared = await page.evaluate(async () => {
    const { writeLook, readLook, decodeLook } = await import('/demo/share.ts');
    const url = new URL(location.href);
    const value = { brush: window.viewer.brush, pixels: Array.from(crypto.getRandomValues(new Uint8Array(8000))) };
    await writeLook(url, value);
    const large = url.hash.startsWith('#look=') && !url.searchParams.has('look');
    const recovered = await decodeLook(readLook(url));
    await writeLook(url, { brush: { shape: 'oil' } });
    return [large, JSON.stringify(recovered.brush) === JSON.stringify(value.brush), !url.hash && url.searchParams.has('look')];
  });
  assert.deepEqual(shared, [true, true, true]);

  // All stock brushes draw one quad per splat without per-dab dynamics.
  // Read persisted legacy keys through the same migration as the preset menu.
  const legacySettings = await page.evaluate(async () => {
    const { resolvePreset, saveUserPreset } = await import('/demo/presets.ts');
    const { defaultBrush, builtInBrushes, brushPresets } = await import('/src/index.ts');
    const { brushTips } = await import('/src/brushes/packing.ts');
    localStorage.setItem('sploot.presets', JSON.stringify({ Old: {
      shape: 'oil', tip: { texture: true, pattern: 'lines', patternMode: 'and' },
      rules: [{ brush: 'pencil', tip: { texture: false, pattern: 'noise' } }],
    } }));
    const old = resolvePreset('user:Old');
    const stored = saveUserPreset('Custom', window.viewer.brush);
    const variants = [...builtInBrushes.filter(b => b.shape !== 'stamp'), ...Object.values(brushPresets)];
    const compatible = variants.filter(p => {
      const { copies, dabs, urls } = brushTips({ ...defaultBrush, ...p });
      return copies === 1 && !dabs && !urls.length;
    });
    const off = brushTips({ ...defaultBrush, rules: [{ off: true, brush: 'stamp', tip: window.viewer.brush.tip }] });
    return { count: compatible.length, main: old.tip, rule: old.rules[0].tip, custom: stored && resolvePreset('user:Custom').tip,
      disabled: [off.copies, off.urls.length] };
  });
  assert.deepEqual(legacySettings, { count: 27, main: { detail: true, texture: 'lines', textureMode: 'and' },
    rule: { detail: false, texture: 'noise' }, custom: saved.tip, disabled: [1, 0] });

  // Exercise the descriptor path separately from the raw and compressed sample sections.
  const descriptor = await page.evaluate(async () => {
    const { convertAbr } = await import('/demo/brush-import.ts');
    const bounds = { w: 2, h: 1 };
    const shape = { type: 'computed', hardness: 0.45, roundness: 0.8, size: 120, angle: 45 };
    const result = await convertAbr({
      patterns: [{ id: 'paper', name: 'Paper', bounds, data: new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]) }],
      samples: [{ id: 'nib', bounds, alpha: new Uint8Array([0, 255]) }],
      brushes: [{ name: 'Charcoal', group: ['Dry'], shape,
        texture: { id: 'paper', blendMode: 'color burn', depthDynamics: { control: 'pen pressure', jitter: 0.1, steps: 4 },
          scale: 0.8, depth: 0.4, brightness: 20, contrast: 5 },
        dualBrush: { shape: { ...shape, type: 'sampled', sampledData: 'nib', size: 60 }, blendMode: 'multiply', count: 2 },
      }],
    }, 'Sketch');
    const { group, tip } = result.brushes[0];
    return [result.brushes.length, group, tip.hardness, tip.dualSize, tip.dualHead.width, tip.textureMap.name,
      tip.textureMode, tip.depthControl, tip.textureBrightness, tip.textureScale];
  });
  assert.deepEqual(descriptor, [1, 'Sketch / Dry', 0.45, 0.5, 2, 'Paper', 'color-burn', 'pressure', 0.2, 0.8]);

  // Read the actual projected tip at the same animation step, varying the
  // camera distance and render resolution independently. Use CSS pixels.
  const { jitter, turns } = await page.evaluate(async () => {
    const { SplootViewer, parseSplat } = await import('/src/index.ts');
    const canvas = document.body.appendChild(document.createElement('canvas'));
    canvas.style.cssText = 'width:256px;height:128px';
    const v = new SplootViewer({ canvas, pixelRatio: 2, fov: 90, brush: 'impressionist', colorSampling: false });
    const data = new ArrayBuffer(32);
    new Float32Array(data).set([0.6, 0.16, 0.05], 3);
    new Uint8Array(data).set([100, 175, 235, 255, 255, 128, 128, 128], 24);
    await v.setSplats(parseSplat(data), { fit: false });
    const gl = v.renderer.gl;
    function tip(settings, time = 1400) {
      v.setAnimation(null);
      if (settings) v.setAnimation({ turn: 0, movePx: 0, size: 0, curve: 0, hue: 0, saturation: 0, ...settings });
      v.draw(time, true);
      const raw = new Uint32Array(4);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, v.renderer.fbo);
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.readPixels(0, 0, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, raw);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      const centre = new Float32Array(raw.buffer), axes = new Float16Array(raw.buffer);
      return [(centre[0] + axes[4]) * 128, (centre[1] + axes[5]) * 64];
    }
    function measure(distance, scale) {
      v.controls.set({ target: [0, 0, 0], distance, yaw: 0, pitch: 0 });
      v.setRenderScale(scale);
      const [x, y] = tip(null);
      return [{ turnBy: 'screen', turnPx: 2 }, { movePx: 2 }, { sizeBy: 'screen', sizePx: 2 },
        { turn: 8 }, { moveBy: 'object', move: 0.2 }, { size: 0.2 }, { moveBy: 'width', move: 0.2 }].map(settings => {
        const [tx, ty] = tip(settings);
        return Math.hypot(tx - x, ty - y);
      });
    }
    const jitter = [measure(1, 1), measure(10, 1), measure(1, 0.5)];
    // A near-perpendicular oil tip can cross 90° with just 0.4 px of
    // animation. Match the Gaussian angle but keep a custom brush width.
    const turns = [1, 0.5].map(amount => {
      v.setBrush({ shape: 'oil', tip: {
        angle: 89.99, angleLock: 1, angleJitter: 0, sizeJitter: 0, sampleShape: 1,
        sampleShapeParts: { width: { amount: 0.183 }, angle: { amount } },
      } });
      const [x, y] = tip(null);
      return [{ turnBy: 'screen', turnPx: 0.4 }, { turn: 1 }].map(settings =>
        Math.max(...[0, 200, 400, 600].map(time => {
          const [tx, ty] = tip(settings, time);
          return Math.abs(Math.atan2(x * ty - y * tx, x * tx + y * ty)) * 180 / Math.PI;
        })));
    });
    v.dispose();
    canvas.remove();
    return { jitter, turns };
  });
  const [near, far, reduced] = jitter;
  for (let i = 0; i < 3; i++) {
    assert.ok(near[i] > 0.5 && Math.abs(far[i] - near[i]) < 0.12 && Math.abs(reduced[i] - near[i]) < 0.12, JSON.stringify(jitter));
    assert.ok(near[i + 3] > 7 * far[i + 3] && far[i + 3] > 0, JSON.stringify(jitter));
  }
  assert.equal(near[4], near[6]);
  const [locked, partial] = turns;
  assert.deepEqual(locked, [0, 0], 'A Gaussian-aligned tip must keep its direction across animation steps');
  assert.ok(partial.every(angle => angle > 0 && angle < 1), JSON.stringify(partial));

  // Measure coverage on a white background. Catch a missed GPU upload,
  // wrong mask polarity, stale texture slots and snapshot races.
  console.log('Round-tripped settings');
  const coverage = await page.evaluate(async () => {
    const v = window.viewer;
    const { head, textureMap } = v.brush.tip;
    v.setAnimation(null); // Compare brush masks with identical stroke poses.
    v.setEffects([]);
    v.setBackground('#ffffff', 0);
    v.controls.set({ target: [0, 0, 0], distance: 1.2, yaw: 0, pitch: 0 });
    async function ink(extra) {
      v.setBrush({ shape: 'stamp', rules: [], thinning: 0, tip: { head, sizeJitter: 0, angleJitter: 0, colorJitter: 0,
        angleLock: 1, sampleColor: 0, bend: 0, ...extra } });
      const image = new Image();
      image.src = await v.snapshot();
      await image.decode();
      const c = document.createElement('canvas');
      c.width = image.width; c.height = image.height;
      const g = c.getContext('2d');
      g.drawImage(image, 0, 0);
      const pixels = g.getImageData(0, 0, c.width, c.height).data;
      const halves = [0, 0];
      for (let i = 0; i < pixels.length; i += 4) halves[Number((i / 4) % c.width > c.width / 2)] += 255 - pixels[i];
      return halves;
    }
    const result = [];
    for (const extra of [{}, { flipX: true }, { texture: 'custom', textureMap, textureDepth: 1, textureMode: 'multiply' },
      { texture: 'custom', textureMap, textureDepth: 1, textureMode: 'multiply', textureInvert: true },
      { dualBrush: true, dualShape: 'stamp', dualHead: head, dualFlip: true },
      { spacing: 0.3, count: 2, scatter: 0.3, noise: true, wetEdges: true, hueJitter: 0.2, flowJitter: 0.3 },
      { flowControl: 'pressure', brushPose: true, overridePressure: true, posePressure: 0 },
      { flowControl: 'pressure', brushPose: true, overridePressure: true, posePressure: 0, transfer: false },
      { sizeControl: 'tilt' },
      { count: 8, scatter: 3, countControl: 'pressure', scatterControl: 'pressure', brushPose: true, overridePressure: true, posePressure: 0 },
      { angleControl: 'wheel', brushPose: true, poseWheel: 0.5 }]) result.push(await ink(extra));
    return result;
  });
  console.log('Brush ink by half', coverage);
  const [left, right, pattern, inverted, dual, scatter, zeroFlow, restored, tilt, noScatter, turned] = coverage;
  assert.ok(left[0] > left[1] * 5 && right[1] > right[0] * 5);
  assert.ok(Math.abs((pattern[0] + inverted[0]) / left[0] - 1) < 0.1);
  assert.ok(dual[0] < left[0] * 0.1 && scatter[0] + scatter[1] > 0);
  assert.ok(zeroFlow[0] < left[0] * 0.01 && Math.abs(restored[0] / left[0] - 1) < 0.01);
  assert.ok(Math.abs(tilt[0] / left[0] - 1) < 0.01 && Math.abs(noScatter[0] / left[0] - 1) < 0.01);
  assert.ok(turned[1] > turned[0] * 5);
  assert.deepEqual(errors, []);
  console.log('Brush import, rule editing, persistence, export, narrow layout and WebGL checks passed.');
} finally {
  await browser.close();
  await server.close();
}
