import { describe, expect, it } from 'vitest';
import { mobileRatio, touchLayout } from '../src/mobile';
import { stickAxes } from '../src/touch';

describe('mobile layout', () => {
  it('recognises iPadOS with either user agent, even with a trackpad', () => {
    expect(touchLayout('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', 5, true, 768)).toBe('tablet');
    expect(touchLayout('Mozilla/5.0 (Macintosh; Intel Mac OS X)', 5, false, 768)).toBe('tablet');
    expect(touchLayout('Mozilla/5.0 (Macintosh; Intel Mac OS X)', 0, false, 768)).toBeNull();
  });

  it('chooses compact phone controls and keeps fine-pointer desktops unchanged', () => {
    expect(touchLayout('iPhone', 5, true, 390)).toBe('phone');
    expect(touchLayout('Android', 5, true, 412)).toBe('phone');
    expect(touchLayout('Android', 5, true, 800)).toBe('tablet');
    expect(touchLayout('Windows', 5, false, 768)).toBeNull();
    expect(touchLayout('Linux', 0, false, 360)).toBeNull();
  });

  it('keeps render targets within budget at every screen size', () => {
    for (const [w, h] of [[844, 390], [1194, 834], [1366, 1024], [1920, 1080]]) {
      const ratio = mobileRatio(w, h);
      expect(ratio).toBeGreaterThan(0);
      expect(ratio).toBeLessThanOrEqual(1);
      expect(Math.floor(w * ratio) * Math.floor(h * ratio)).toBeLessThanOrEqual(540_000);
    }
    expect(mobileRatio(844, 390)).toBe(1);
  });
});

describe('touch sticks', () => {
  it('ignores centre drift and scales continuously from rest to full travel', () => {
    expect(stickAxes(0.05, 0.04)).toEqual({ x: 0, y: 0 });
    expect(stickAxes(0, -0.56).y).toBeCloseTo(-0.5);
    expect(stickAxes(1, 0)).toEqual({ x: 1, y: 0 });
  });

  it('keeps a diagonal at full strength after dragging outside the ring', () => {
    const { x, y } = stickAxes(-3, 4);
    expect(x).toBeCloseTo(-0.6);
    expect(y).toBeCloseTo(0.8);
    expect(Math.hypot(x, y)).toBeCloseTo(1);
  });
});
