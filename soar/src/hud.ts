import { type Flyer, LAND_FROM, LAND_LOOK, SNEAK_SPEED } from './flight';
import { UPDRAFT_NAMES } from './world';

export const movementHints = {
  keys: {
    wall: [['WASD', 'Climb'], ['Space', 'Leap'], ['S + Space', 'Jump away'], ['C', 'Let go']],
    flying: [['W', 'Dive'], ['S', 'Flare'], ['Hold C', 'Fine pitch'], ['A/D', 'Bank'], ['Shift', 'Tuck'], ['Hold Space', 'Brake / land / grab wall']],
  },
  pad: {
    wall: [['LS', 'Climb'], ['A/×', 'Leap'], ['LS ↓ + A/×', 'Jump away'], ['B/○', 'Let go']],
    flying: [['LS', 'Dive / flare / bank'], ['RT/R2', 'Tuck'], ['LT/L2', 'Brake / land'], ['Hold A/×', 'Grab wall']],
  },
} as const;

export function controlHints(help: HTMLElement, items: readonly (readonly [string, string])[]) {
  help.replaceChildren(...items.map(([key, action]) => {
    const item = document.createElement('span'), cap = document.createElement('kbd');
    cap.textContent = key;
    item.append(cap, action);
    return item;
  }));
}

export function setReadout(el: HTMLElement, value: string) {
  if (el.textContent !== value) el.textContent = value;
}
function setMeter(el: HTMLElement, value: number, low: boolean) {
  const percent = String(Math.round(100 * value));
  if (el.getAttribute('aria-valuenow') !== percent) {
    el.setAttribute('aria-valuenow', percent);
    el.style.setProperty('--fill', percent + '%');
  }
  el.classList.toggle('low', low);
}

export function movementState(flyer: Flyer, input: 'keys' | 'pad' | 'touch', walking: boolean) {
  if (flyer.noclip) return 'Noclip';
  if (flyer.climb) return flyer.climb.lower ? 'Lowering' : 'Pull-up';
  if (flyer.wall) return 'Climbing';
  if (flyer.mode === 'mounted') return 'Riding the sky walrus';
  if (flyer.mode === 'ground') {
    if (flyer.sliding) return 'Sliding';
    if (!flyer.canSprint) return 'Catching breath';
    if (flyer.crouch > 0.5) {
      return flyer.stealthSprint && Math.hypot(flyer.vel[0], flyer.vel[2]) > SNEAK_SPEED ? 'Stealth sprint' : 'Sneaking';
    }
    if (flyer.riding) return 'On the sky whale';
    return walking && input === 'keys' ? 'Walking' : 'On foot';
  }
  if (flyer.mode === 'crashed') return 'Out cold…';
  if (flyer.mode === 'air') return 'In the air';
  if (flyer.landingWarning && flyer.landIn < 2 && flyer.landHeight < LAND_FROM && flyer.vel[1] < 0) {
    return LAND_WARNINGS[flyer.landingWarning];
  }
  if (flyer.landAssist > 0.05 && flyer.touchdown) return landingText(flyer);
  if (flyer.airBrake > 0.3) return 'Air brake';
  if (flyer.updraft && flyer.lift > 2) return `${UPDRAFT_NAMES[flyer.updraft.kind]}  +${flyer.lift.toFixed(0)} m/s`;
  if (flyer.updraft) return `Drawn into a ${UPDRAFT_NAMES[flyer.updraft.kind].toLowerCase()}…`;
  if (flyer.touchdown && flyer.landIn < LAND_LOOK && flyer.landHeight < LAND_FROM) {
    return input === 'pad' ? 'Hold LT/L2 to land' : input === 'touch' ? 'Hold Brake to land' : 'Hold Space to land';
  }
  return 'Wingsuit';
}
const LAND_WARNINGS = {
  speed: 'Too fast — brake', descent: 'Dropping too fast — flare', clearance: 'No room to land',
};
/** The auto-lander at work: how far she's still to come down, and close in, how she'll land. */
const LANDS_AS = { soft: 'three-point', run: 'run it out', brace: 'two-foot catch', fourpoint: 'hands down', crash: 'crash landing!' } as const;
const ROLLS = { shoulder: 'shoulder roll', dive: 'dive roll', tuck: 'tuck roll' } as const;
function landingText(flyer: Flyer) {
  const h = flyer.landHeight;
  const move = flyer.landAs === 'roll' ? ROLLS[flyer.rollStyle] : LANDS_AS[flyer.landAs];
  return h > 12 ? `Landing  ${Math.round(h)} m` : `Landing — ${move}`;
}

/** Both maps use the same gauges and report landings and falls. */
export function playerHud(flyer: Flyer, root: HTMLElement, bannerEl: HTMLElement, platformCount = 0) {
  function meter(id: string, label: string) {
    const bar = document.createElement('div');
    bar.id = id;
    bar.role = 'meter';
    bar.ariaLabel = label;
    bar.ariaValueNow = '100';
    bar.append(document.createElement('i'));
    root.append(bar);
    return bar;
  }
  const health = meter('health', 'Health'), stamina = meter('stamina', 'Stamina');
  let bannerTimer = 0, lostBefore = flyer.lost, lastMode = flyer.mode;

  function meters() {
    setMeter(health, flyer.health, flyer.health < 0.4);
    setMeter(stamina, flyer.stamina, !flyer.canSprint || !flyer.canAffordExecution);
  }
  function banner(text: string, seconds = 2) {
    bannerEl.textContent = text;
    bannerEl.classList.add('show');
    bannerTimer = seconds;
  }
  function reset() {
    lastMode = flyer.mode;
    lostBefore = flyer.lost;
    bannerTimer = 0;
    bannerEl.textContent = '';
    bannerEl.classList.remove('show');
  }
  function update(dt: number) {
    // (Lost below the clouds and put back: said, and not as a landing or a getting-up.)
    if (flyer.lost !== lostBefore) { lostBefore = flyer.lost; lastMode = flyer.mode; banner('Lost in the clouds', 2); }
    if (flyer.mode !== lastMode) {
      if (flyer.mode === 'crashed') banner(flyer.message);
      if (lastMode === 'crashed' && flyer.mode === 'flying') banner('Came round — flying again', 1.5);
      if (lastMode === 'crashed' && flyer.mode === 'ground') banner('Back on her feet', 1.5);
      if (flyer.mode === 'ground' && (lastMode === 'flying' || (lastMode === 'air' && flyer.busy))) {
        const move = flyer.landing === 'roll' ? ROLLS[flyer.rollStyle]
          : { fourpoint: 'four-point', run: 'ran it out', soft: 'three-point', brace: 'two-foot catch', getup: 'back on her feet' }[flyer.landing];
        banner(`Landed — ${move}`);
      }
      if (platformCount && flyer.justLanded) {
        banner(`Platform ${flyer.landed.size} of ${platformCount} — checkpoint`, 2.5);
        flyer.justLanded = null;
      }
      lastMode = flyer.mode;
    }
    if (bannerTimer > 0 && (bannerTimer -= dt) <= 0) bannerEl.classList.remove('show');
  }

  return {
    meters, update, reset, banner,
    get lost() { return flyer.lost !== lostBefore; },
    get modeChanged() { return flyer.mode !== lastMode; },
  };
}
