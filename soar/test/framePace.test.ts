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
  it('sheds excessive Soar2 supersampling in one resize after a run of 17 fps frames', () => {
    const pace = new FramePace(true);
    let ratio = 2;
    for (let i = 0; i < 5; i++) expect(pace.sample(0.0598, ratio, 2)).toBe(2);
    ratio = pace.sample(0.0598, ratio, 2);
    expect(ratio).toBe(1);
    for (let i = 0; i < 180; i++) expect(pace.sample(1 / 60, ratio, 2)).toBe(ratio);
  });

  it('targets a 60 Hz frame on Soar2 with mixed fixed and per-pixel work', () => {
    const pace = new FramePace(true);
    let ratio = 2;
    const changes = [];
    // 30.9 ms at 2x. The fixed portion means the initial area estimate
    // will need one small correction once the new frame time settles.
    const cost = () => 0.006 + 0.0249 * (ratio / 2) ** 2;
    for (let frame = 0; frame < 360; frame++) {
      const next = pace.sample(Math.max(1 / 60, cost()), ratio, 2);
      if (next !== ratio) changes.push([frame, next]);
      ratio = next;
    }
    expect(changes[0]).toEqual([5, 1.375]);
    expect(changes).toHaveLength(2);
    expect(ratio).toBe(1.25);
    expect(cost()).toBeLessThan(1 / 60);
  });

  it('keeps native detail across isolated slow frames and a capped 50 Hz display', () => {
    const pace = new FramePace(true);
    for (let i = 0; i < 240; i++) expect(pace.sample(i % 30 === 0 ? 0.08 : 1 / 60, 1, 1)).toBe(1);
    let ratio = 1;
    for (let i = 0; i < 80; i++) ratio = pace.sample(1 / 50, ratio, 1);
    expect(ratio).toBe(0.875);
    for (let i = 0; i < 360; i++) ratio = pace.sample(1 / 50, ratio, 1);
    expect(ratio).toBe(1);
  });

  it('keeps supersampling across a hitch and never cuts below native in the fast response', () => {
    const pace = new FramePace(true);
    for (const dt of [0.2, 0.2, 0.2, 0.2, 0.2, 1 / 60, 0.05]) expect(pace.sample(dt, 2, 2)).toBe(2);
    const slow = new FramePace(true);
    let ratio = 1.5;
    for (let i = 0; i < 6; i++) ratio = slow.sample(0.15, ratio, 2);
    expect(ratio).toBe(1);
  });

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
