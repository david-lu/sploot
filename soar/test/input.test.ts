import { describe, expect, it } from 'vitest';
import { Flyer, NOCLIP_SPEED } from '../src/flight';
import { Gamepads, hasShortcutModifier, heldControls, menuIndex } from '../src/input';
import { empty, flying, gliding, keys, len, run } from './helpers';

function pad(axes: number[] = [], ...held: number[]) {
  const buttons = Array.from({ length: 17 }, (_, i) => ({
    pressed: held.includes(i), touched: held.includes(i), value: Number(held.includes(i)),
  }));
  return { connected: true, mapping: 'standard' as const, axes, buttons };
}

const sample = (p: ReturnType<typeof pad>) => new Gamepads().poll([p])!;
const controls = (p: ReturnType<typeof pad>) => keys(heldControls(new Set(), sample(p)));

it('leaves modified Tab to the system and allows Shift+Tab in menus', () => {
  const tab = { code: 'Tab', altKey: false, metaKey: false, ctrlKey: false } as KeyboardEvent;
  expect(hasShortcutModifier(tab)).toBe(false);
  expect(hasShortcutModifier({ ...tab, shiftKey: true })).toBe(false);
  for (const key of ['altKey', 'metaKey', 'ctrlKey']) {
    expect(hasShortcutModifier({ ...tab, [key]: true })).toBe(true);
    expect(hasShortcutModifier({ ...tab, shiftKey: true, [key]: true })).toBe(true);
  }
});

it('cycles through every menu item in either direction, including from an unset choice', () => {
  expect([-1, 0, 1, 2, 3].map(i => menuIndex(i, 1, 4))).toEqual([0, 1, 2, 3, 0]);
  expect([-1, 0, 1, 2, 3].map(i => menuIndex(i, -1, 4))).toEqual([3, 3, 0, 1, 2]);
});

describe('controller input', () => {
  it('ignores drift on both sticks and caps diagonal input at full travel', () => {
    expect(sample(pad([0.1, -0.1, -0.08, 0.1])).active).toBe(false);
    const c = sample(pad([1, -1, -1, 1]));
    expect(c.moveForward).toBeCloseTo(Math.SQRT1_2);
    expect(c.moveRight).toBeCloseTo(Math.SQRT1_2);
    expect(c.lookX).toBeCloseTo(-Math.SQRT1_2);
    expect(c.lookY).toBeCloseTo(Math.SQRT1_2);
  });

  it('taps only once per press even if the browser mutates the same buttons', () => {
    const pads = new Gamepads(), p = pad([], 0, 2, 3, 8, 9, 14);
    const poll = () => pads.poll([null, p])!;
    expect(poll()).toMatchObject({ jump: true, melee: true, interact: true, inventory: true, pause: true, respawn: true });
    expect(poll()).toMatchObject({ jump: false, melee: false, interact: false, inventory: false, pause: false, respawn: false, jumpHeld: true });
    p.buttons[0].pressed = false;
    expect(poll().jumpHeld).toBe(false);
    p.buttons[0].pressed = true;
    expect(poll()).toMatchObject({ jump: true, melee: false, pause: false });
  });

  it('leaves D-pad up and down unbound and keeps the reset buttons', () => {
    const unused = sample(pad([], 12, 13));
    expect(unused.active).toBe(false);
    expect(unused).not.toHaveProperty('help');
    expect(unused).not.toHaveProperty('noclip');
    expect(sample(pad([], 14))).toMatchObject({ respawn: true, tower: false });
    expect(sample(pad([], 15))).toMatchObject({ respawn: false, tower: true });
  });

  it('steps through the pause menu and adjusts a setting once per D-pad press', () => {
    const pads = new Gamepads();
    const menu = (...buttons: number[]) => pads.poll([pad([], ...buttons)], true)!;
    expect(menu(13)).toMatchObject({ active: true, menuStep: 1, menuAdjust: 0 });
    expect(menu(13).menuStep).toBe(0);
    expect(menu(12).menuStep).toBe(-1);
    expect(menu(14).menuAdjust).toBe(-1);
    expect(menu(14).menuAdjust).toBe(0);
    expect(menu(15).menuAdjust).toBe(1);
  });

  it('calls the walrus once per stick click and reads held altitude controls', () => {
    const pads = new Gamepads(), p = pad([], 10, 3);
    expect(pads.poll([p])?.summon).toBe(true);
    expect(pads.poll([p])?.summon).toBe(false);
    expect(controls(p).rise).toBe(true);
    expect(controls(pad([], 1)).sink).toBe(true);
    expect(heldControls(new Set(['KeyE'])).rise).toBe(true);
    expect(heldControls(new Set(['KeyQ'])).sink).toBe(true);
  });

  it('finds an active pad, releases its inputs on disconnect and accepts a replacement', () => {
    const pads = new Gamepads(), p = pad([1], 0, 7);
    expect(pads.poll([pad(), null, p])).toMatchObject({ moveRight: 1, jump: true, fast: true });
    expect(pads.poll([pad(), null, null])?.active).toBe(false);
    expect(pads.poll([null, { ...p, mapping: '' }, { ...p, connected: false }])).toBeUndefined();
    expect(pads.poll([null, null, p])?.jump).toBe(true);
    expect(pads.poll([])).toBeUndefined();
  });

  it('combines keys and controller input per axis and keeps opposing keys cancelled', () => {
    const p = sample(pad([0, -0.58], 7));
    const held = new Set(['KeyA', 'Space']);
    expect(heldControls(held, p)).toMatchObject({ moveRight: -1, moveForward: expect.closeTo(0.5), shift: true, brake: true });
    held.add('KeyS');
    held.add('ArrowUp');
    expect(heldControls(held, p).moveForward).toBe(0);
    expect(heldControls(held)).toMatchObject({ moveRight: -1, shift: false, brake: true });
  });

  it('takes one crouch tap per B press and keeps slow noclip independent of walk', () => {
    const pads = new Gamepads(), p = pad([], 1);
    expect(pads.poll([p])).toMatchObject({ crouch: true, sink: true });
    expect(pads.poll([p])).toMatchObject({ crouch: false, sink: true });
    const c = new Set(['KeyC']);
    expect(heldControls(c).walk).toBe(false);
    expect(heldControls(c, undefined, { noclip: true }).walk).toBe(true);
    expect(heldControls(new Set(), undefined, { walk: true, noclip: true }).walk).toBe(false);
    expect(heldControls(new Set(), undefined, { walk: true }).walk).toBe(true);
  });

  it('scales pace on foot and in noclip while keeping keyboard diagonals at running speed', () => {
    const f = new Flyer({ ...empty, spawn: { pos: [0, 0, 0], yaw: 0 } });
    run(f, 1, controls(pad([0, -0.58])));
    expect(f.vel[2]).toBeCloseTo(f.runSpeed / 2);
    run(f, 1, keys({ forward: true, right: true }));
    expect(len(f.vel)).toBeCloseTo(f.runSpeed);
    run(f, 1, controls(pad([0, -1], 7)));
    expect(len(f.vel)).toBeCloseTo(f.sprintSpeed);
    run(f, 1, controls(pad([0, -1], 6)));
    expect(len(f.vel)).toBeCloseTo(f.walkSpeed);
    f.setNoclip(true);
    run(f, 1, controls(pad([0.58, 0])));
    expect(f.vel[0]).toBeCloseTo(-NOCLIP_SPEED / 2);
    run(f, 1, controls(pad([], 1, 6)));
    expect(f.vel[1]).toBeLessThan(0);
  });

  it('banks and dives proportionally, then brakes or tucks on the triggers', () => {
    const fly = (x: number, y: number) => {
      const f = gliding();
      run(f, 0.25, controls(pad([x, y])));
      return f;
    };
    expect(fly(0.58, 0).lean).toBeCloseTo(fly(1, 0).lean / 2);
    const half = fly(0, -0.58);
    expect(half.aoa).toBeGreaterThan(fly(0, -1).aoa);
    expect(half.aoa).toBeLessThan(fly(0, 0).aoa);
    expect(fly(0, 1).aoa).toBeGreaterThan(fly(0, 0).aoa);
    run(half, 1, controls(pad([], 6)));
    expect(half.airBrake).toBeGreaterThan(0.95);
    run(half, 1, controls(pad([], 7)));
    expect(half.airBrake).toBeLessThan(0.05);
    expect(half.tuck).toBeGreaterThan(0.95);
  });

  it.each(['KeyW', 'KeyS'])('holding C with %s gives one-third pitch without weakening the bank', code => {
    const held = new Set([code, 'KeyD', 'KeyC']);
    const fine = gliding(), analogue = gliding();
    run(fine, 0.5, keys(heldControls(held)));
    run(analogue, 0.5, keys({ moveForward: code === 'KeyW' ? 1 / 3 : -1 / 3, right: true }));
    expect(fine.vel).toEqual(analogue.vel);
    held.delete('KeyC');
    run(fine, 0.5, keys(heldControls(held)));
    expect(fine.work).toBeGreaterThan(0.95);
  });

  it('lets the trigger brake immediately even while holding the button that opened the suit', () => {
    const f = flying(empty, [0, 5000, 0], [0, -14, 58]);
    run(f, 0.3, controls(pad([], 0)));
    expect(f.airBrake).toBe(0);
    run(f, 1, controls(pad([], 0, 6)));
    expect(f.airBrake).toBeGreaterThan(0.95);
    run(f, 1, controls(pad([], 0)));
    expect(f.airBrake).toBeLessThan(0.05);
    run(f, 0.1, controls(pad()));
    run(f, 1, controls(pad([], 0)));
    expect(f.airBrake).toBeGreaterThan(0.95);
  });
});
