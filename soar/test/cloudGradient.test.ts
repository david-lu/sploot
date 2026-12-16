import { describe, expect, it } from 'vitest';
import { Color } from 'three';
import {
  addCloudStop, bandWeight, editableGradient, MAX_CLOUD_STOPS, moveCloudStop, newBounceGradient, newCloudGradient, removeCloudStop,
  stopColour, validCloudGradient,
} from '../src/cloudGradient';
import { CloudBandPalette } from '../src/cloudGradientShader';
import { applyLook, CLEAR, currentLook, PALETTE_REV, setSunHeight, SKIES, upgradeLighting } from '../src/looks';

describe('cloud gradient', () => {
  it('shows the current palette at its light values while a previous edit is disabled', () => {
    const cloudGradient = newCloudGradient();
    cloudGradient.enabled = true;
    cloudGradient.stops[3].away = '#ffd650';
    addCloudStop(cloudGradient, CLEAR, 0.51);
    const look = { ...CLEAR, awayGradients: { cloudGradient }, customHaze: null, cloudPalette: 'Clear day' };
    const visible = () => editableGradient(look.awayGradients, 'cloudGradient', look.cloudHighlightSoftness);
    expect(visible()).toBe(cloudGradient);
    applyLook(look, 'Apricot sky');
    const preset = visible();
    expect(preset.stops.map(s => s.at)).toEqual([0, 0.32, 0.66, 1]);
    expect(preset.stops.map(s => stopColour(look, s, 'away'))).toEqual([
      look.cloudAwayDeep, look.cloudAwayShade, look.cloudAwayMid, look.cloudAwayLit,
    ]);
    expect(preset.blends).toEqual(newCloudGradient(look.cloudHighlightSoftness).blends);
    moveCloudStop(preset, 1, 0.25);
    cloudGradient.enabled = true;
    expect(visible().stops.map(s => s.at)).toEqual([0, 0.32, 0.51, 0.66, 1]);
    expect(stopColour(look, visible().stops.at(-1)!, 'away')).toBe('#ffd650');
  });

  it('samples the edited values for shadow, mist and sheen after limiting bright shadows', () => {
    const g = newCloudGradient();
    g.enabled = true;
    removeCloudStop(g, 1);
    moveCloudStop(g, 1, 0.50);
    g.stops[0].away = '#ffffff';
    g.stops[1].away = '#808080';
    g.stops[2].away = '#fff0b0';
    const p = new CloudBandPalette();
    p.set({ ...CLEAR, awayGradients: { cloudGradient: g } });
    const toward = Array.from({ length: 4 }, () => new Color(0));
    const away = Array.from({ length: 4 }, () => new Color(0));
    p.solve((target, out) => out.copy(target), toward, away);
    expect(toward.every(c => c.getHex() === 0)).toBe(true);
    expect(away.map(c => c.getHexString()).slice(0, 2)).toEqual(['808080', '808080']);
    const halfTone = new Color('#808080').lerp(new Color('#fff0b0'), bandWeight(0.32, g.blends[1]));
    expect(away[2].getHex()).toBe(halfTone.getHex());
    expect(away[3].getHexString()).toBe('fff0b0');
    expect(g.stops[0].away).toBe('#ffffff');
  });

  it('links bounce to its own two swatches and keeps hand-painted bounce stops across look changes', () => {
    const key = 'cloudBounceGradient';
    const g = newBounceGradient();
    const look = { ...CLEAR, cloudPalette: 'Clear day', customHaze: null, cloudBounceGradient: g };
    const end = g.stops.at(-1)!;
    expect(stopColour(look, end, 'toward', key)).toBe(look.cloudBounceColour);
    expect(stopColour(look, end, 'away', key)).toBe(look.cloudAwayBounce);
    const i = addCloudStop(g, look, 0.5, key);
    const main = newCloudGradient();
    const j = addCloudStop(main, look, 0.5);
    expect(g.stops[i].toward).not.toBe(main.stops[j].toward);
    g.enabled = true;
    g.stops[i].away = '#9088aa';
    g.blends[i].texture = 'Grain';
    expect(currentLook(look)).toBe('');
    applyLook(look, 'Apricot sky');
    expect(currentLook(look)).toBe('Apricot sky');
    expect(g.enabled).toBe(false);
    expect(g.stops[i].away).toBe('#9088aa');
    expect(g.blends[i].texture).toBe('Grain');
    expect(stopColour(look, end, 'away', key)).toBe(SKIES['Apricot sky'].cloudAwayBounce);
    expect(validCloudGradient(g)).toBe(true);
  });

  it('packs both ramps at full capacity with separate exposure ceilings and switches each off independently', () => {
    const cloudGradient = newCloudGradient(), cloudBounceGradient = newBounceGradient();
    for (const g of [cloudGradient, cloudBounceGradient]) {
      g.enabled = true;
      for (const at of [0.12, 0.24, 0.51, 0.88]) addCloudStop(g, CLEAR, at);
    }
    cloudBounceGradient.stops[0].toward = '#ffffff';
    cloudBounceGradient.stops.at(-1)!.toward = '#332211';
    const p = new CloudBandPalette();
    const solve = () => {
      p.set({ ...CLEAR, cloudGradient, cloudBounceGradient });
      p.solve((input, out) => out.copy(input));
    };
    solve();
    const { bandCount, bounceBandCount, bandToward } = p.uniforms;
    expect([bandCount.value, bounceBandCount.value]).toEqual([MAX_CLOUD_STOPS, MAX_CLOUD_STOPS]);
    const main = bandToward.value.slice(0, MAX_CLOUD_STOPS).map(v => v.clone());
    expect(main.at(-1)!.x).toBeGreaterThan(bandToward.value[MAX_CLOUD_STOPS].x);
    const y = bandToward.value.slice(MAX_CLOUD_STOPS).map(v => 0.2126 * v.x + 0.7152 * v.y + 0.0722 * v.z);
    expect(y.every((v, i) => !i || v + 1e-6 >= y[i - 1])).toBe(true);
    cloudBounceGradient.enabled = false;
    solve();
    expect(bandToward.value.slice(0, MAX_CLOUD_STOPS)).toEqual(main);
    expect([bandCount.value, bounceBandCount.value]).toEqual([MAX_CLOUD_STOPS, 0]);
    cloudGradient.enabled = false;
    cloudBounceGradient.enabled = true;
    solve();
    expect([bandCount.value, bounceBandCount.value]).toEqual([0, MAX_CLOUD_STOPS]);
  });

  it('softens only the last blend for Apricot sky and preserves saved adjustments', () => {
    const preset = SKIES['Apricot sky'];
    const original = newCloudGradient(CLEAR.cloudHighlightSoftness);
    const apricot = newCloudGradient(preset.cloudHighlightSoftness);
    expect(apricot.blends[2].softness).toBeGreaterThan(original.blends[2].softness);
    original.blends[2].softness = apricot.blends[2].softness;
    expect(apricot).toEqual(original);

    const saved: Record<string, unknown> = { ...preset, cloudPalette: 'Apricot sky', cloudRev: PALETTE_REV };
    delete saved.cloudHighlightSoftness;
    upgradeLighting(saved);
    expect(saved.cloudHighlightSoftness).toBe(preset.cloudHighlightSoftness);
    saved.cloudHighlightSoftness = 0;
    upgradeLighting(saved);
    expect(saved.cloudHighlightSoftness).toBe(0);
  });

  it('splits a blend into independent copies, then rejoins it without changing other bands', () => {
    const g = newCloudGradient();
    const original = structuredClone(g);
    const i = addCloudStop(g, CLEAR, 0.49);
    expect(i).toBe(2);
    expect(g.blends[1]).toEqual(g.blends[2]);
    expect(g.stops[i].away).not.toBe(g.stops[i].toward);
    Object.assign(g.blends[2], { texture: 'Grain', softness: 0.8, bleed: 0.9, strength: 1.4, size: 2 });
    expect(g.blends[1]).toEqual(original.blends[1]);
    removeCloudStop(g, i);
    expect(g).toEqual(original);
  });

  it('pins the endpoints, keeps stops ordered and guards the shader capacity', () => {
    const g = newCloudGradient();
    moveCloudStop(g, 1, 0.98);
    expect(g.stops[1].at).toBe(0.62);
    expect(addCloudStop(g, CLEAR, 0.64)).toBe(-1);
    moveCloudStop(g, 0, 0.28);
    moveCloudStop(g, 3, 0.76);
    removeCloudStop(g, 0);
    removeCloudStop(g, 3);
    for (const x of [0.1, 0.2, 0.3, 0.4]) expect(addCloudStop(g, CLEAR, x)).toBeGreaterThan(0);
    expect(addCloudStop(g, CLEAR, 0.85)).toBe(-1);
    expect(g.stops).toHaveLength(MAX_CLOUD_STOPS);
    expect(validCloudGradient(g)).toBe(true);
    while (g.stops.length > 2) removeCloudStop(g, 1);
    expect(g.blends).toHaveLength(1);
    expect(validCloudGradient(g)).toBe(true);
  });

  it('preserves the light order for sharp, continuous and bleeding transitions', () => {
    const blend = newCloudGradient().blends[0];
    for (const softness of [0, 0.25, 0.5, 0.75, 1]) for (const bleed of [0, 0.2, 1]) {
      const curve = Array.from({ length: 101 }, (_, j) => bandWeight(j / 100, { ...blend, softness, bleed }));
      expect(curve[0]).toBe(0);
      expect(curve[100]).toBe(1);
      expect(curve.every((v, i) => !i || v >= curve[i - 1])).toBe(true);
      if (bleed) expect(curve[50]).toBeGreaterThan(0.5);
    }
    expect(bandWeight(0.25, { ...blend, softness: 1, bleed: 0 })).toBe(0.25);
  });

  it('keeps manual colours, relinks each direction independently and recovers edits across preset changes', () => {
    const g = newCloudGradient();
    const look = { ...CLEAR, cloudGradient: g, cloudPalette: 'Clear day', customHaze: null };
    expect(currentLook(look)).toBe('Clear day');
    g.enabled = true;
    g.stops[1].away = '#86749a';
    expect(currentLook(look)).toBe('');
    moveCloudStop(g, 1, 0.51);
    setSunHeight(look, 9);
    expect(stopColour(look, g.stops[1], 'toward')).toBe(look.cloudColShade);
    expect(stopColour(look, g.stops[1], 'away')).toBe('#86749a');
    applyLook(look, 'Storm light');
    expect(currentLook(look)).toBe('Storm light');
    expect(g.enabled).toBe(false);
    expect(g.stops[1].at).toBe(0.51);
    expect(g.stops[1].away).toBe('#86749a');
    g.stops[1].away = null;
    expect(stopColour(look, g.stops[1], 'away')).toBe(SKIES['Storm light'].cloudAwayShade);
  });

  it('rejects malformed or out-of-range saved gradients', () => {
    const g = newCloudGradient();
    expect(validCloudGradient(JSON.parse(JSON.stringify(g)))).toBe(true);
    for (const invalid of [null, {}, { ...g, enabled: 1 }, { ...g, blends: [] }, { ...g, stops: [null, ...g.stops.slice(1)] }])
      expect(validCloudGradient(invalid)).toBe(false);
    for (const edit of [{ texture: 'x' }, { size: 0 }, { strength: Infinity }, { bleed: -0.3 }, { softness: NaN }]) {
      const bad = structuredClone(g);
      Object.assign(bad.blends[0], edit);
      expect(validCloudGradient(bad)).toBe(false);
    }
    for (const edit of [{ at: 0 }, { at: 1 }, { source: -1 }, { toward: '#free' }, { away: 5 }]) {
      const bad = structuredClone(g);
      Object.assign(bad.stops[1], edit);
      expect(validCloudGradient(bad)).toBe(false);
    }
  });

  it('limits overbright shadow paint after solving both directions and switches fully off', () => {
    const cloudGradient = newCloudGradient();
    cloudGradient.enabled = true;
    cloudGradient.stops[0].away = '#ffffff';
    cloudGradient.stops[2].toward = '#080808';
    const p = new CloudBandPalette();
    p.set({ ...CLEAR, cloudGradient });
    p.solve((input, out) => out.copy(input));
    for (const ramp of [p.uniforms.bandToward, p.uniforms.bandAway]) {
      const y = ramp.value.slice(0, 4).map(c => 0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z);
      expect(y.every((v, i) => !i || v + 1e-6 >= y[i - 1])).toBe(true);
    }
    expect(cloudGradient.stops[0].away).toBe('#ffffff');
    expect(p.uniforms.bandCount.value).toBe(4);
    p.set(CLEAR);
    expect(p.uniforms.bandCount.value).toBe(0);
  });
});
