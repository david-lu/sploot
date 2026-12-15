import { describe, expect, it } from 'vitest';
import { FramePace } from '../src/framePace';

function screen(limit = 1) {
  const pace = new FramePace();
  let ratio = limit;
  return (fps: number, seconds: number, cap = limit) => {
    for (let i = 0; i < fps * seconds; i++) ratio = pace.sample(1 / fps, ratio, cap);
    return ratio;
  };
}

describe('adaptive sharpness', () => {
  it('responds to a sustained slow start without needing a faster opening view', () => {
    const draw = screen();
    expect(draw(32, 0.5)).toBe(1);
    expect(draw(32, 0.5)).toBe(0.75);
    expect(draw(48, 4)).toBe(0.75);
    expect(draw(60, 9)).toBe(1);
  });

  it('keeps full resolution after a short hitch or a fast refresh rate', () => {
    const draw = screen();
    expect(draw(120, 1)).toBe(1);
    expect(draw(24, 0.5)).toBe(1);
    expect(draw(60, 3)).toBe(1);
  });

  it('restores native size when reducing resolution cannot improve a capped frame rate', () => {
    const draw = screen();
    expect(draw(30, 1.5)).toBe(0.75);
    expect(draw(30, 4)).toBe(1);
    expect(draw(30, 20)).toBe(1);
  });

  it('steps down rapidly on a slow high-density display and respects manual limits', () => {
    const draw = screen(2);
    expect(draw(20, 1.2)).toBe(1.5);
    expect(draw(20, 1.2)).toBe(1);
    expect(draw(60, 12, 1.25)).toBe(1.25);
    expect(screen(0.5)(20, 10)).toBe(0.5);
  });

  it('holds off another increase after an unsuccessful recovery', () => {
    const draw = screen();
    expect(draw(32, 1)).toBe(0.75);
    expect(draw(60, 9)).toBe(1);
    expect(draw(32, 2)).toBe(0.75);
    expect(draw(60, 15)).toBe(0.75);
  });
});
