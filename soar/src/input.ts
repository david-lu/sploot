export { cameraMove } from '../../monet/src/locomotion';

/** Leave shortcuts such as Alt+Tab to the OS or browser. Shift+Tab still navigates. */
export function hasShortcutModifier(event: KeyboardEvent) {
  return event.altKey || event.ctrlKey || event.metaKey;
}

/** Wrap at either end. A menu with no selection starts at the first or last item. */
export function menuIndex(current: number, step: number, length: number) {
  if (current < 0) return step < 0 ? length - 1 : 0;
  return (current + step + length) % length;
}

/** Browser gamepads use the standard layout. Axes point right and down. */
type Pad = Pick<Gamepad, 'mapping' | 'connected' | 'axes' | 'buttons'>;

export function connectedPads() {
  // A browser can expose the API and still deny access to an embedded game.
  try { return navigator.getGamepads?.() ?? []; } catch { return []; }
}

/** A circular dead zone, with the rest of the travel mapped back onto the unit disc. */
function stick(x = 0, y = 0, look = false) {
  const radius = Math.hypot(x, y), dead = 0.16;
  if (radius <= dead) return [0, 0];
  const amount = Math.min(1, (radius - dead) / (1 - dead));
  // Finer camera adjustments near the centre.
  const scale = amount * (look ? 0.4 + 0.6 * amount : 1) / radius;
  return [x * scale, y * scale];
}

function sample(pad: Pad, held: number, pressed: number) {
  const [x, y, rx, ry] = pad.axes;
  const [moveRight, down] = stick(x, y);
  const [lookX, lookY] = stick(rx, ry, true);
  const downNow = (i: number) => !!(held & (1 << i));
  const tapped = (i: number) => !!(pressed & (1 << i));
  return {
    active: !!(held || moveRight || down || lookX || lookY),
    moveRight, moveForward: -down, lookX, lookY,
    jump: tapped(0), jumpHeld: downNow(0), crouch: tapped(1), sink: downNow(1), melee: tapped(2), interact: tapped(3),
    zoom: Number(downNow(4)) - Number(downNow(5)),
    slow: downNow(6), fast: downNow(7), summon: tapped(10), rise: downNow(3),
    inventory: tapped(8), pause: tapped(9), respawn: tapped(14), tower: tapped(15),
    menuStep: Number(tapped(13)) - Number(tapped(12)),
    menuAdjust: Number(tapped(15)) - Number(tapped(14)),
  };
}

/** Poll once per rendered frame, including while paused. Keep edges separate from held buttons. */
export class Gamepads {
  private held: number[] = [];
  private current = -1;

  poll(pads: readonly (Pad | null)[], inMenu = false) {
    let selected: ReturnType<typeof sample> | undefined;
    let index = -1;
    this.held.length = pads.length;
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (!pad?.connected || pad.mapping !== 'standard') { this.held[i] = 0; continue; }
      // Copy the button bits. Browsers may update the same Gamepad object in place.
      let held = 0;
      // An unbound button shouldn't take over the controls or switch the hints.
      for (const b of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 14, 15]) if (pad.buttons[b]?.pressed) held |= 1 << b;
      if (inMenu) for (const b of [12, 13]) if (pad.buttons[b]?.pressed) held |= 1 << b;
      const state = sample(pad, held, held & ~this.held[i]);
      this.held[i] = held;
      // A second pad can take over when the first is idle.
      if (!selected || (state.active && (!selected.active || i === this.current))) {
        selected = state;
        index = i;
      }
    }
    this.current = index;
    return selected;
  }
}

/** Keyboard directions take precedence per axis, so the two devices can be used together. */
export function heldControls(keys: ReadonlySet<string>, pad?: ReturnType<typeof sample>, { walk = false, noclip = false } = {}) {
  const forward = keys.has('KeyW') || keys.has('ArrowUp'), back = keys.has('KeyS') || keys.has('ArrowDown');
  const right = keys.has('KeyD') || keys.has('ArrowRight'), left = keys.has('KeyA') || keys.has('ArrowLeft');
  return {
    moveForward: forward || back ? Number(forward) - Number(back) : pad?.moveForward ?? 0,
    moveRight: right || left ? Number(right) - Number(left) : pad?.moveRight ?? 0,
    shift: keys.has('ShiftLeft') || keys.has('ShiftRight') || !!pad?.fast,
    finePitch: keys.has('KeyC'),
    walk: (noclip ? keys.has('KeyC') : walk) || !!pad?.slow,
    brake: keys.has('Space') || !!pad?.jumpHeld,
    brakeTrigger: !!pad?.slow,
    rise: keys.has('KeyE') || (!noclip && !!pad?.rise),
    sink: keys.has('KeyQ') || !!pad?.sink,
  };
}
