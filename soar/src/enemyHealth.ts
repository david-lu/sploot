import { MathUtils, type Vector3 } from 'three';

interface Target { hp: number }
interface Bar { el: HTMLDivElement; target?: Target; hp: number }

/** Reuse the visible meters as enemies and individual machine parts come into view. */
export class EnemyHealthBars {
  private layer = document.createElement('div');
  private bars: Bar[] = [];
  private count = 0;
  private visible = 0;

  constructor(into: HTMLElement, id: string) {
    this.layer.id = id;
    this.layer.className = 'enemy-health';
    into.append(this.layer);
  }

  private create(): Bar {
    const el = document.createElement('div');
    el.setAttribute('role', 'meter');
    el.setAttribute('aria-valuemin', '0');
    this.layer.append(el);
    const bar = { el, hp: 0 };
    this.bars.push(bar);
    return bar;
  }

  show(p: Vector3, distance: number, target: Target, max: number, label: string, part = '') {
    const bar = this.bars[this.count] ?? this.create();
    const { el } = bar;
    if (this.count >= this.visible) el.hidden = false;
    this.count++;
    const same = bar.target === target;
    if (!same) {
      bar.target = target;
      el.dataset.part = part;
      el.setAttribute('aria-label', label);
      el.setAttribute('aria-valuemax', String(max));
    }
    if (!same || bar.hp !== target.hp) {
      // A pooled bar must never trail the health of its previous owner.
      el.classList.toggle('damaged', same && target.hp < bar.hp);
      bar.hp = target.hp;
      el.setAttribute('aria-valuenow', String(bar.hp));
      el.style.setProperty('--fill', `${100 * bar.hp / max}%`);
    }

    el.style.left = `${50 * (1 + p.x)}%`;
    el.style.top = `${50 * (1 - p.y)}%`;
    const { smoothstep } = MathUtils;
    el.style.scale = String(1 - (part ? 0.4 * smoothstep(distance, 10, 60) : 0.48 * smoothstep(distance, 6, 32)));
    el.style.opacity = String(1 - (part ? smoothstep(distance, 80, 110) : smoothstep(distance, 40, 55)));
    return el;
  }

  finish() {
    for (let i = this.count; i < this.visible; i++) {
      this.bars[i].el.hidden = true;
      this.bars[i].target = undefined;
    }
    this.visible = this.count;
    this.count = 0;
  }
}
