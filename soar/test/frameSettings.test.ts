import { describe, expect, it } from 'vitest';
import { cloudDetailScale, FrameResolution, frameTargets, resolveFrameSettings } from '../src/frameSettings';
import { QUALITY_PRESETS, type Quality } from '../src/quality';

const display = { width: 1280, height: 720, deviceRatio: 2, maxDimension: 4096, mobile: false };
const request = {
  quality: QUALITY_PRESETS.High, nearCloudRange: 700,
  cloudSharp: true, sharp: 2, adaptiveSharpness: true,
};

describe('resolved frame settings', () => {
  it.each([
    ['Low', 2, false, true],
    ['Medium', 4, false, false],
    ['High', 8, true, false],
    ['Ultra', 12, true, false],
  ] as const)('resolves %s once for all passes', (preset, rays, smoothing, fast) => {
    const quality = QUALITY_PRESETS[preset];
    const gpu = resolveFrameSettings({ ...request, quality }, 'webgpu');
    expect(gpu).toMatchObject({
      probeRays: rays, cachedAir: preset !== 'Ultra', fastShading: fast, multisampleEffects: smoothing,
      nearCloudRange: 700, nativeClouds: true,
    });
    const gl = resolveFrameSettings({ ...request, quality }, 'webgl');
    expect(gl).toMatchObject({ probeRays: 0, cachedAir: false, fastShading: false, multisampleEffects: smoothing });
    expect(gl.quality).toEqual(quality);
  });

  it('keeps custom preferences across fallback and isolates the current frame from panel edits', () => {
    const custom = { ...request, quality: { ...request.quality } as Quality };
    custom.quality.effectAA = 1;
    const before = resolveFrameSettings(custom, 'webgpu');
    const gl = resolveFrameSettings(custom, 'webgl');
    expect(gl.quality).toEqual(custom.quality);
    expect(resolveFrameSettings(custom, 'webgpu')).toEqual(before);
    custom.quality.effectAA = 4;
    custom.quality.perPixelAir = true;
    expect(before.quality.effectAA).toBe(1);
    expect(before.multisampleEffects).toBe(false);
    expect(before.cachedAir).toBe(true);
    expect(resolveFrameSettings(custom, 'webgpu').probeRays).toBe(12);
  });

  it('restores requested sharpness after device, mobile and display limits change', () => {
    const resolution = new FrameResolution();
    const prefs = resolveFrameSettings(request, 'webgpu');
    expect(resolution.configure(prefs, display)).toBe(2);
    expect(resolution.configure(prefs, { ...display, width: 8192 })).toBe(0.5);
    expect(resolution.configure(prefs, { ...display, height: 4096 })).toBe(1);
    expect(resolution.configure(prefs, { ...display, deviceRatio: 1.25 })).toBe(1.25);
    const mobile = resolution.configure(prefs, { ...display, mobile: true });
    expect(mobile * mobile * display.width * display.height).toBeCloseTo(540000);
    expect(resolution.configure(prefs, display)).toBe(2);
    expect(prefs.sharpness).toBe(2);
  });

  it('keeps adaptive scale across unrelated edits and restores full resolution when disabled', () => {
    const resolution = new FrameResolution();
    const prefs = resolveFrameSettings(request, 'webgpu');
    resolution.configure(prefs, display);
    for (let i = 0; i < 40; i++) resolution.advance(1 / 30);
    const reduced = resolution.ratio;
    expect(reduced).toBeLessThan(2);
    expect(resolution.limit).toBe(2);
    const changed = resolveFrameSettings({ ...request, quality: QUALITY_PRESETS.Ultra }, 'webgpu');
    expect(resolution.configure(changed, display)).toBe(reduced);
    expect(resolution.configure({ ...changed, adaptive: false }, display)).toBe(2);
    for (let i = 0; i < 40; i++) resolution.advance(1 / 30);
    expect(resolution.ratio).toBe(2);
  });

  it('bounds the first Soar2 frame, recovers on fast hardware and leaves manual sharpness alone', () => {
    const resolution = new FrameResolution(1440 * 900);
    const prefs = resolveFrameSettings(request, 'webgl');
    const ratio = resolution.configure(prefs, display);
    expect(ratio).toBe(1.125);
    expect(resolution.limit).toBe(2);
    for (let i = 0; i < 540; i++) resolution.advance(1 / 60);
    expect(resolution.ratio).toBeGreaterThan(ratio);
    expect(resolution.configure({ ...prefs, adaptive: false }, display)).toBe(2);
    for (let i = 0; i < 80; i++) resolution.advance(0.42);
    expect(resolution.ratio).toBe(2);
  });

  it('bounds the first fullscreen frame even when the requested sharpness still fits', () => {
    const small = { ...display, width: 640, height: 400 };
    const large = { ...display, width: 1440, height: 900 };
    const prefs = resolveFrameSettings(request, 'webgl');
    const resolution = new FrameResolution(1440 * 900);
    expect(resolution.configure(prefs, small)).toBe(2);
    expect(resolution.configure(prefs, large)).toBe(1);
    expect(resolution.limit).toBe(2);
    expect(resolution.configure(prefs, { ...large, width: 1441 })).toBe(1);
    expect(resolution.configure(prefs, small)).toBe(2);
    expect(resolution.configure({ ...prefs, adaptive: false }, large)).toBe(2);
    const original = new FrameResolution();
    original.configure(prefs, small);
    expect(original.configure(prefs, large)).toBe(2);
  });

  it('keeps recovered detail through small resizes and uses it to size a larger frame', () => {
    const resolution = new FrameResolution(1440 * 900);
    const prefs = resolveFrameSettings(request, 'webgl');
    resolution.configure(prefs, display);
    for (let i = 0; i < 540; i++) resolution.advance(1 / 60);
    expect(resolution.ratio).toBe(1.375);
    expect(resolution.configure(prefs, { ...display, width: 1281 })).toBe(1.375);
    // A gradual drag must eventually reduce the work too.
    for (let width = 1282; width <= 1920; width++) resolution.configure(prefs, { ...display, width });
    expect(resolution.ratio).toBe(1.125);
    for (let i = 0; i < 540; i++) resolution.advance(1 / 60);
    expect(resolution.ratio).toBe(1.375);
  });

  it('never raises a slow Soar2 frame when growth lowers the memory limit', () => {
    const resolution = new FrameResolution(1440 * 900);
    const prefs = resolveFrameSettings(request, 'webgl');
    resolution.configure(prefs, display);
    for (let i = 0; i < 45; i++) resolution.advance(0.09);
    expect(resolution.ratio).toBe(0.5);
    expect(resolution.configure(prefs, { ...display, width: 1920, height: 1080 })).toBe(0.5);
    expect(resolution.limit).toBeLessThan(2);
    // Reversing the drag by a single pixel changes that limit again.
    expect(resolution.configure(prefs, { ...display, width: 1919, height: 1080 })).toBe(0.5);
  });

  it('can escape repeated multi-second frames without resizing on one hitch', () => {
    const resolution = new FrameResolution(1440 * 900);
    const prefs = resolveFrameSettings({ ...request, sharp: 1 }, 'webgl');
    expect(resolution.configure(prefs, display)).toBe(1);
    resolution.advance(5);
    for (let i = 0; i < 90; i++) resolution.advance(1 / 60);
    expect(resolution.ratio).toBe(1);
    for (let i = 0; i < 30; i++) resolution.advance(0.42);
    expect(resolution.ratio).toBe(0.5);
    for (let i = 0; i < 540; i++) resolution.advance(1 / 60);
    expect(resolution.ratio).toBe(0.75);
  });

  it('keeps cloud targets valid when a narrow viewport rounds down to zero pixels', () => {
    for (const native of [true, false]) {
      expect(frameTargets(1, 1, 0, 0, 0.5, native)).toMatchObject({ cloudWidth: 1, cloudHeight: 1, meshHeight: 1 });
    }
  });

  it.each([true, false])('keeps cloud LOD independent of raster size with native clouds %s', native => {
    const full = frameTargets(1280, 720, 2560, 1440, 2, native);
    const reduced = frameTargets(1280, 720, 960, 540, 2, native);
    expect(full).toMatchObject({
      width: 2560, height: 1440, cloudWidth: native ? 2560 : 1280, cloudHeight: native ? 1440 : 720,
    });
    expect(reduced.cloudWidth).toBe(960);
    expect(reduced.cloudHeight).toBe(540);
    expect(reduced.meshHeight).toBe(full.meshHeight);
    expect(full.meshHeight).toBe(native ? 1440 : 720);
    const high = resolveFrameSettings(request, 'webgpu');
    expect(cloudDetailScale(high, reduced.meshRatio)).toBe(native ? 0.4 : 0.8);
    expect(cloudDetailScale(resolveFrameSettings(request, 'webgl'), reduced.meshRatio)).toBe(1);
  });
});

describe('raster memory budget', () => {
  it('caps large displays and restores the requested sharpness on smaller ones', () => {
    const resolution = new FrameResolution();
    const settings = resolveFrameSettings(request, 'webgpu');
    const large = { ...display, width: 7680, height: 4320, maxDimension: 16384 };
    const ratio = resolution.configure(settings, large);
    expect(ratio).toBeLessThan(1);
    expect(large.width * large.height * ratio ** 2 * 232).toBeCloseTo(1408 * 1024 ** 2);
    expect(resolution.configure(settings, display)).toBe(2);
  });

  it('accounts for separate cloud attachments above CSS resolution', () => {
    const settings = resolveFrameSettings({ ...request, cloudSharp: false }, 'webgpu');
    const pixels = display.width * display.height;
    const resolution = new FrameResolution();
    expect(resolution.configure(settings, { ...display, targetBudgetBytes: pixels * 260 })).toBe(1);
    const ratio = resolution.configure(settings, { ...display, targetBudgetBytes: pixels * 400 });
    expect(pixels * (ratio ** 2 * 140 + 156)).toBeCloseTo(pixels * 400);
  });
});
