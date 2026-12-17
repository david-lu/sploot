import type { Flyer } from './flight';
import type { heldControls } from './input';
import { layout } from './mobile';
import { icon, showIcon, type TouchIcon } from './touchIcons';
import './touch.css';

type Press = 'primary' | 'attack' | 'aim' | 'stance' | 'call' | 'use' | 'reset';
interface Handlers {
  press(action: Press): void;
  look(dx: number, dy: number): void;
  pause(): void;
  settings(): void;
}

export function stickAxes(x: number, y: number) {
  const radius = Math.hypot(x, y);
  const scale = radius > 0.12 ? Math.min(1, (radius - 0.12) / 0.88) / radius : 0;
  return { x: x * scale, y: y * scale };
}

// Each control owns one pointer. Releasing a thumb must leave the other
// stick and any held buttons alone, even when a finger slides off a button.
export function track(node: HTMLElement, start: (e: PointerEvent) => void, move?: (e: PointerEvent) => void, release?: () => void) {
  let id: number | undefined;
  function reset() {
    if (id === undefined) return;
    const previous = id;
    id = undefined;
    node.classList.remove('held');
    if (node.hasPointerCapture(previous)) node.releasePointerCapture(previous);
    release?.();
  }
  node.addEventListener('pointerdown', e => {
    if (id !== undefined || e.button !== 0 || (node.tagName === 'CANVAS' && e.pointerType === 'mouse')) return;
    e.preventDefault();
    node.setPointerCapture(e.pointerId);
    id = e.pointerId;
    node.classList.add('held');
    start(e);
  });
  if (move) node.addEventListener('pointermove', e => { if (id === e.pointerId) move(e); });
  const end = (e: PointerEvent) => { if (id === e.pointerId) reset(); };
  node.addEventListener('pointerup', end);
  node.addEventListener('pointercancel', end);
  node.addEventListener('lostpointercapture', end);
  return reset;
}

export function stick(parent: HTMLElement, name: string) {
  const base = document.createElement('div');
  base.className = 'touch-stick';
  base.id = 'touch-' + name.toLowerCase();
  base.role = 'group';
  base.ariaLabel = name;
  base.innerHTML = `<svg class="directions" viewBox="0 0 100 100" aria-hidden="true">
    <path d="m45 13 5-4 5 4M45 87l5 4 5-4M13 45l-4 5 4 5M87 45l4 5-4 5"/>
  </svg>`;
  const knob = document.createElement('i');
  if (name === 'Look') knob.innerHTML = icon('Look');
  base.append(knob);
  parent.append(base);
  let cx = 0, cy = 0, radius = 1;
  const state = { x: 0, y: 0 };
  const move = (e: PointerEvent) => {
    const axes = stickAxes((e.clientX - cx) / radius, (e.clientY - cy) / radius);
    Object.assign(state, axes);
    knob.style.transform = 'translate(' + axes.x * radius + 'px,' + axes.y * radius + 'px)';
  };
  const reset = track(base, e => {
    const rect = base.getBoundingClientRect();
    cx = rect.x + rect.width / 2;
    cy = rect.y + rect.height / 2;
    radius = rect.width * 0.34;
    move(e);
  }, move, () => {
    state.x = state.y = 0;
    knob.style.transform = '';
  });
  return { state, reset, base };
}

export function touchControls(canvas: HTMLCanvasElement, handlers: Handlers) {
  const overlay = document.createElement('div');
  overlay.id = 'touch-controls';
  overlay.innerHTML = `
    <div class="touch-tools">
      <button id="touch-settings" aria-label="Settings" aria-controls="panel">
        <svg viewBox="0 0 24 24"><path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/></svg>
      </button>
      <button id="touch-pause" aria-label="Pause">
        <svg viewBox="0 0 24 24"><path d="M8 5v14m8-14v14" stroke-width="3"/></svg>
        <svg viewBox="0 0 24 24"><path d="m7 4 12 8-12 8z"/></svg>
      </button>
    </div>
    <div class="touch-left"></div>
    <div class="touch-right"></div>`;
  document.body.append(overlay);
  const tools = overlay.querySelector<HTMLElement>('.touch-tools')!;
  const left = overlay.querySelector<HTMLElement>('.touch-left')!;
  const right = overlay.querySelector<HTMLElement>('.touch-right')!;
  const meters = { alt: 'Altitude', spd: 'Airspeed', health: 'Health', stamina: 'Stamina' } as const;
  for (const [id, name] of Object.entries(meters)) {
    const row = document.getElementById(id)!.parentElement!;
    row.querySelector('span')!.insertAdjacentHTML('beforebegin', icon(name));
  }
  const inventory = document.getElementById('open-inventory')!;
  inventory.setAttribute('aria-label', 'Inventory');
  tools.prepend(inventory, document.getElementById('fullscreen')!);
  const pause = overlay.querySelector<HTMLButtonElement>('#touch-pause')!;
  pause.onclick = handlers.pause;
  overlay.querySelector<HTMLButtonElement>('#touch-settings')!.onclick = handlers.settings;
  overlay.addEventListener('contextmenu', e => e.preventDefault());
  overlay.addEventListener('keydown', e => { if (e.code === 'Space') e.stopPropagation(); });

  const move = stick(left, 'Move');
  const look = layout === 'tablet' ? stick(right, 'Look') : undefined;
  let x = 0, y = 0, dragging = false;
  const resets = [move.reset, track(canvas, e => {
    dragging = true;
    x = e.clientX; y = e.clientY;
  }, e => {
    handlers.look((e.clientX - x) * 0.006, (e.clientY - y) * 0.006);
    x = e.clientX; y = e.clientY;
  }, () => { dragging = false; })];
  if (look) resets.push(look.reset);

  function button(parent: HTMLElement, action: Press | 'fast', name: TouchIcon) {
    const node = document.createElement('button');
    node.id = 'touch-' + action;
    showIcon(node, name);
    parent.append(node);
    const press = () => { if (action !== 'fast') handlers.press(action); };
    resets.push(track(node, press));
    node.onclick = event => { if (!event.detail) press(); };
    return node;
  }
  const call = button(left, 'call', 'Call walrus');
  const stance = button(left, 'stance', 'Crouch');
  const use = button(right, 'use', 'Open crate');
  const primary = button(right, 'primary', 'Jump');
  const attack = button(right, 'attack', 'Strike');
  const aim = button(right, 'aim', 'Aim');
  const fast = button(right, 'fast', 'Sprint');
  const reset = button(overlay, 'reset', 'Respawn');
  const held = (button: HTMLElement) => !button.hidden && button.classList.contains('held');
  function hide(node: HTMLElement, hidden: boolean) {
    if (node.hidden !== hidden) node.hidden = hidden;
  }
  return {
    get looking() { return dragging || !!(look?.state.x || look?.state.y); },
    clear() { for (const release of resets) release(); },
    setPaused(on: boolean) {
      overlay.classList.toggle('paused', on);
      pause.ariaLabel = on ? 'Resume' : 'Pause';
    },
    apply(input: ReturnType<typeof heldControls>, seconds: number) {
      if (move.state.x || move.state.y) {
        input.moveRight = move.state.x;
        input.moveForward = -move.state.y;
      }
      if (look && (look.state.x || look.state.y)) handlers.look(look.state.x * seconds * 3, look.state.y * seconds * 2);
      input.shift ||= held(fast);
      input.brake ||= held(primary);
      input.finePitch ||= held(stance);
      input.rise ||= held(use);
      input.sink ||= held(stance);
    },
    sync(f: Flyer, aiming: boolean, crate: boolean, steer: boolean) {
      const flying = f.mode === 'flying', mounted = f.mode === 'mounted', vertical = mounted || f.noclip;
      const crashed = f.mode === 'crashed' && !f.noclip;
      const movement = flying ? 'Bank & pitch' : f.wall ? 'Climb' : 'Move';
      if (move.base.ariaLabel !== movement) move.base.ariaLabel = movement;
      const camera = flying && steer && !aiming ? 'Steer' : 'Look';
      if (look && look.base.ariaLabel !== camera) look.base.ariaLabel = camera;
      showIcon(primary, f.wall ? 'Leap' : f.noclip ? 'Up' : f.canMount ? 'Board' : mounted ? 'Jump off' : flying ? 'Brake' : f.mode === 'air' ? 'Glide' : 'Jump');
      showIcon(stance, f.wall ? 'Let go' : vertical ? 'Down' : flying ? 'Fine pitch'
        : f.sliding || f.crouch > 0.5 ? 'Stand' : f.canSlide ? 'Slide' : 'Crouch');
      showIcon(fast, vertical ? 'Fast' : flying ? 'Tuck' : 'Sprint');
      showIcon(attack, aiming ? 'Shoot' : f.canJumpKick ? 'Kick' : 'Strike');
      showIcon(aim, aiming ? 'Lower bow' : 'Aim');
      showIcon(use, vertical ? 'Up' : 'Open crate');
      aim.classList.toggle('selected', aiming);
      hide(reset, !crashed);
      hide(primary, crashed || !!f.climb);
      hide(attack, crashed || f.climbing || f.noclip || (mounted && !aiming));
      hide(aim, crashed || f.climbing || f.noclip);
      hide(stance, crashed || (!vertical && f.mode === 'air' && !f.wall));
      hide(fast, crashed || f.climbing);
      hide(call, crashed || vertical || f.climbing);
      hide(use, !mounted && !crate);
    },
  };
}
