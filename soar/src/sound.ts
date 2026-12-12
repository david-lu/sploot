/**
 * soar's sound: a bed of wind that's always there (more of it the higher she
 * is), a rush of air that comes up with her airspeed, her footsteps, and
 * one-shot effects for what happens (the suit opening, a dive, an updraft,
 * jumps, landings, crashes, the gunners' bolts, blows given and taken).
 *
 * The wind and the whooshes are files in public/audio/ when they're there
 * (scripts/fetch-sounds.sh fetches them; public/audio/CREDITS.md says where
 * each is from). Anything without a file, or with one the browser can't
 * decode, is made here: filtered noise for the wind and the whooshes; her feet
 * on the roofs (heel, crunch and scuff, several of each, so no two steps are
 * the same) for footsteps, jumps and landings; a bolt for the gunners' shots; a
 * rush of air for one that goes past her.
 *
 * Browsers start audio only after the page is touched: `unlock()` is called on
 * the first key or click. Sound off (the options, or M) suspends it entirely.
 */

export type Cue = 'suit' | 'dive' | 'updraft' | 'jump' | 'push' | 'step' | 'land' | 'roll' | 'crash' | 'bump' | 'slam' | 'concrete' | 'shot' | 'whiz' | 'hurt' | 'swing' | 'hit' | 'launch' | 'boom';
type Loop = 'bed' | 'rush';

/** Where a sound's file is (public/audio/), tried in order. The rest are made here. */
const FILES: Partial<Record<Cue | Loop, string[]>> = {
  bed: ['wind-loop.ogg', 'wind-loop.mp3'],
  rush: ['wind-woosh-loop.ogg', 'wind-woosh-loop.mp3'],
  suit: ['suit-open.mp3'],
  dive: ['dive.mp3'],
  updraft: ['updraft.mp3'],
  jump: ['jump.mp3'],
};

/** Sounds with several takes, each its own file (all that are there are used, one picked at random each time). */
const takes = (name: string, n: number) => Array.from({ length: n }, (_, k) => `${name}-${k}.mp3`);
const TAKE_FILES: Partial<Record<Cue, string[]>> = {
  // (Half-Life 2's, from hl2sfx.com: see CREDITS.md. Landings are her footsteps too.)
  step: takes('hl2-step', 4),
  shot: takes('hl2-shot', 1),
  whiz: takes('hl2-whiz', 11),
  hurt: takes('hl2-hurt', 5),
  hit: takes('hl2-hit', 6),
  swing: takes('hl2-swing', 1),
  // (Her body against things: a soft knock, a hard one, and the concrete under a hard one.)
  bump: takes('hl2-bump', 7),
  slam: takes('hl2-slam', 6),
  concrete: takes('hl2-concrete', 3),
};

/** How loud each effect plays, before the volume. */
const LEVEL: Record<Cue, number> = { suit: 0.7, dive: 0.135, updraft: 0.5, jump: 0.22, push: 0.55, step: 0.4, land: 0.75, roll: 0.5, crash: 0.8, bump: 0.55, slam: 0.85, concrete: 0.45, shot: 0.55, whiz: 0.7, hurt: 0.7, swing: 0.4, hit: 0.6, launch: 0.6, boom: 0.9 };

/** How many takes of each sound made here (one picked at random each time). */
const TAKES: Partial<Record<Cue, number>> = { boom: 3, step: 8, push: 3, land: 3, shot: 4, hit: 3, hurt: 2, bump: 3, slam: 2 };

export interface Hearing {
  /** 'ground' | 'air' | 'flying' | 'crashed' */
  mode: string;
  /** Her speed through the air (m/s). */
  speed: number;
  /** How high she is over what's below her (m). */
  altitude: number;
  /** The air brake (0 to 1). */
  brake: number;
}

export interface PlayOptions {
  /** Speed and pitch (1: as recorded). */
  rate?: number;
  /** Seconds from now. */
  delay?: number;
  /** 0 to 1: how far off it sounds (quieter in its highs). */
  far?: number;
  /** Where it is, left (-1) to right (1); and, if it moves, where it ends up by the time it's played out. */
  pan?: number; panTo?: number;
  /** Its pitch at the end against the start (a Doppler drop as it goes past: under 1). */
  glide?: number;
}

export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private buffers = new Map<Cue | Loop, AudioBuffer[]>();
  private loops: Partial<Record<Loop, { gain: GainNode; filter: BiquadFilterNode; src: AudioBufferSourceNode }>> = {};
  private on = true;
  private level = 0.8;
  private paused = false;
  /** When each cue last played (s, the audio clock), so none stutters; and the take last played, so none repeats. */
  private last = new Map<Cue, number>();
  private lastTake = new Map<Cue, number>();

  constructor(private readonly base: string) {}

  /** Start the audio (from a key or a click: browsers allow it no sooner). Safe to call again. */
  unlock() {
    if (this.ctx) { this.apply(); return; }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = this.ctx = new Ctx();
    this.master = ctx.createGain();
    this.master.gain.value = this.level;
    this.master.connect(ctx.destination);
    // (Made at once, so there's sound straight away; a file, once it's in, takes its place.)
    for (const name of ['bed', 'rush', 'suit', 'dive', 'updraft', 'jump', 'push', 'step', 'land', 'roll', 'crash', 'bump', 'slam', 'concrete', 'shot', 'whiz', 'hurt', 'swing', 'hit', 'launch', 'boom'] as (Cue | Loop)[]) {
      this.buffers.set(name, Array.from({ length: TAKES[name as Cue] ?? 1 }, (_, k) => synth(ctx, name, k)));
    }
    this.startLoop('bed');
    this.startLoop('rush');
    void this.loadFiles();
    this.apply();
  }

  /** Sound on or off, and the volume (0 to 1). */
  set(on: boolean, volume: number) {
    this.on = on; this.level = volume;
    this.apply();
  }

  /** Paused, it's silent (and costs nothing). */
  pause(p: boolean) { this.paused = p; this.apply(); }

  private apply() {
    const ctx = this.ctx;
    if (!ctx) return;
    this.master.gain.setTargetAtTime(this.level, ctx.currentTime, 0.05);
    if (this.on && !this.paused) void ctx.resume();
    else void ctx.suspend();
  }

  /** The wind, as she is now: called each frame. */
  update(h: Hearing) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime, clamp = (v: number) => Math.max(0, Math.min(1, v));
    const airborne = h.mode !== 'ground';
    // The bed: always there, stronger and brighter the higher she is.
    const high = clamp(h.altitude / 800);
    const bed = this.loops.bed;
    if (bed) {
      bed.gain.gain.setTargetAtTime(0.22 + 0.2 * high, t, 0.5);
      bed.filter.frequency.setTargetAtTime(900 + 1600 * high, t, 0.5);
    }
    // The rush: her own airflow, up with her speed (and with the brake, spread flat into the wind).
    // (Heard from a glide's pace and louder all the way to a dive's: well over the bed by a fast glide, so speed is heard.)
    const fast = airborne ? clamp((h.speed - 10) / 80) : 0;
    const rush = this.loops.rush;
    if (rush) {
      const amount = Math.min(1, Math.pow(fast, 0.8) + h.brake * 0.25 * fast);
      rush.gain.gain.setTargetAtTime(1.7 * amount, t, 0.15);
      rush.filter.frequency.setTargetAtTime(450 + 7500 * fast, t, 0.15);
      rush.src.playbackRate.setTargetAtTime(0.8 + 0.5 * fast, t, 0.3);
    }
  }

  /** An effect, once (gain on top of its own level). */
  play(cue: Cue, gain = 1, o: PlayOptions = {}) {
    const ctx = this.ctx, takes = this.buffers.get(cue);
    if (!ctx || !takes?.length || ctx.state !== 'running' || gain <= 0.01) return;
    const t = ctx.currentTime + (o.delay ?? 0);
    if (!o.delay && t - (this.last.get(cue) ?? -1) < 0.05) return;
    this.last.set(cue, t);
    // (A different take from the last, where there's more than one.)
    let take = Math.floor(Math.random() * takes.length);
    if (takes.length > 1 && take === this.lastTake.get(cue)) take = (take + 1) % takes.length;
    this.lastTake.set(cue, take);
    const src = ctx.createBufferSource();
    src.buffer = takes[take];
    src.playbackRate.value = (o.rate ?? 1) * (0.94 + Math.random() * 0.12);
    const g = ctx.createGain();
    g.gain.value = LEVEL[cue] * gain;
    let out: AudioNode = src;
    if (o.far) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 18000 * Math.pow(1 - Math.min(1, o.far), 2) + 700;
      out = out.connect(f);
    }
    if (o.pan !== undefined) {
      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(o.pan, t);
      if (o.panTo !== undefined) p.pan.linearRampToValueAtTime(o.panTo, t + takes[take].duration / src.playbackRate.value);
      out = out.connect(p);
    }
    if (o.glide) {
      const r0 = src.playbackRate.value;
      src.playbackRate.setValueAtTime(r0, t);
      src.playbackRate.exponentialRampToValueAtTime(r0 * o.glide, t + takes[take].duration / r0);
    }
    out.connect(g).connect(this.master);
    src.start(t);
  }

  private startLoop(name: Loop) {
    const ctx = this.ctx!;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1000;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    filter.connect(gain).connect(this.master);
    const src = ctx.createBufferSource();
    src.buffer = this.buffers.get(name)![0];
    src.loop = true;
    src.connect(filter);
    src.start();
    this.loops[name] = { gain, filter, src };
  }

  /** The files, each in place of what was made for it as it arrives. */
  private async loadFiles() {
    const ctx = this.ctx!;
    const decode = async (file: string) => {
      try {
        const res = await fetch(`${this.base}audio/${file}`);
        // (Vite's dev server answers a missing file with the page: not audio.)
        if (!res.ok || (res.headers.get('content-type') ?? '').includes('text/html')) return null;
        return await ctx.decodeAudioData(await res.arrayBuffer());
      } catch { return null; }
    };
    await Promise.all((Object.keys(TAKE_FILES) as Cue[]).map(async (name) => {
      // (Each take as .ogg, or .mp3 where the browser won't decode that: Safari.)
      const takes = await Promise.all(TAKE_FILES[name]!.map(async (f) => (await decode(f)) ?? decode(f.replace(/\.ogg$/, '.mp3'))));
      const got = takes.filter((b): b is AudioBuffer => !!b);
      if (got.length) this.buffers.set(name, got);
    }));
    await Promise.all((Object.keys(FILES) as (Cue | Loop)[]).map(async (name) => {
      for (const file of FILES[name]!) {
        try {
          const res = await fetch(`${this.base}audio/${file}`);
          // (Vite's dev server answers a missing file with the page: not audio.)
          if (!res.ok || (res.headers.get('content-type') ?? '').includes('text/html')) continue;
          const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
          this.buffers.set(name, [buffer]);
          if (name === 'bed' || name === 'rush') this.swapLoop(name, buffer);
          return;
        } catch { /* (not there, or not a format this browser decodes: the next, or the one made here) */ }
      }
    }));
  }

  private swapLoop(name: Loop, buffer: AudioBuffer) {
    const ctx = this.ctx!, loop = this.loops[name];
    if (!loop) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.playbackRate.value = loop.src.playbackRate.value;
    src.connect(loop.filter);
    src.start();
    loop.src.stop();
    loop.src.disconnect();
    loop.src = src;
  }
}

// --- Made here ---

/** A little random generator per take, so each take is its own but the same every time. */
function rng(seed: number) {
  let s = (seed * 2654435761 + 1013904223) >>> 0;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) / 4294967296); };
}

/** A buffer of `seconds`, filled by `fill(out, rate, random)`, then brought to a common peak. */
function make(ctx: AudioContext, seconds: number, seed: number, fill: (d: Float32Array, rate: number, r: () => number) => void, peak = 0.9): AudioBuffer {
  const rate = ctx.sampleRate, b = ctx.createBuffer(1, Math.floor(rate * seconds), rate), d = b.getChannelData(0);
  fill(d, rate, rng(seed));
  let m = 0;
  for (const v of d) m = Math.max(m, Math.abs(v));
  if (m > 0) for (let i = 0; i < d.length; i++) d[i] *= peak / m;
  return b;
}

/** A one-pole lowpass's coefficient for a cutoff (Hz). */
const pole = (hz: number, rate: number) => 1 - Math.exp((-2 * Math.PI * hz) / rate);

/**
 * A hard shoe coming down on concrete, added into `d` from sample `at`: the
 * heel's click (bright and very short), the knock of the slab under it (two
 * short, damped resonances: hard and dull, over in a few hundredths of a
 * second, so not a drum), and a faint scrape as the weight rolls on. `weight`
 * makes it heavier (a landing).
 */
function footfall(d: Float32Array, rate: number, r: () => number, at: number, loud: number, weight: number) {
  const n = d.length;
  const clickHz = 3000 + r() * 2000, knock1 = 150 + r() * 60, knock2 = 700 + r() * 400, scrapeAt = 0.02 + r() * 0.015;
  let hp = 0, bp = 0, sc = 0, sc2 = 0, ph1 = r() * 6.28, ph2 = r() * 6.28;
  for (let i = at; i < n; i++) {
    const t = (i - at) / rate;
    if (t > 0.25) break;
    const x = r() * 2 - 1;
    // The click: noise with its lows taken off, gone in a few milliseconds.
    hp += (x - hp) * pole(1200, rate);
    bp += (x - hp - bp) * pole(clickHz, rate);
    let v = bp * Math.exp(-t / 0.0025) * 1.6;
    // The knock: the slab's two resonances, damped hard.
    ph1 += (2 * Math.PI * knock1) / rate; ph2 += (2 * Math.PI * knock2) / rate;
    v += Math.sin(ph1) * Math.exp(-t / (0.012 + 0.01 * weight)) * (0.5 + 0.6 * weight);
    v += Math.sin(ph2) * Math.exp(-t / 0.006) * 0.35;
    // The scrape: faint and short.
    if (t > scrapeAt) {
      const s = t - scrapeAt, len = 0.025 + 0.03 * weight;
      sc += (x - sc) * pole(3500, rate); sc2 += (x - sc2) * pole(900, rate);
      v += (sc - sc2) * (s / len) * Math.exp(1 - s / len) * (0.08 + 0.12 * weight);
    }
    d[i] += v * loud;
  }
}

function synth(ctx: AudioContext, name: Cue | Loop, take: number): AudioBuffer {
  const seed = name.length * 977 + take * 131 + name.charCodeAt(0);
  switch (name) {
    case 'bed': return windLoop(ctx, 8, 0.02, 0.35);
    case 'rush': return windLoop(ctx, 4, 0.12, 0.15);
    case 'suit': return whoosh(ctx, 0.9, 300, 3200, 0.25);
    case 'dive': return whoosh(ctx, 0.7, 500, 4500, 0.5);
    case 'updraft': return whoosh(ctx, 1.4, 200, 1800, 0.35);
    // (The air of a jump: soft and quick, rising. The push off the roof is 'push', played with it.)
    case 'jump': return whoosh(ctx, 0.45, 700, 2600, 0.35);
    case 'swing': return whoosh(ctx, 0.25, 900, 5000, 0.35);
    // (A bolt going by: a quick, bright rush, loudest as it passes.)
    case 'whiz': return whoosh(ctx, 0.4, 1500, 6000, 0.45);
    case 'step': return make(ctx, 0.3, seed, (d, rate, r) => footfall(d, rate, r, 0, 1, 0.2 + r() * 0.2));
    // Pushing off: the ball of the foot driven into the roof, a hard scuff back along it.
    case 'push': return make(ctx, 0.4, seed, (d, rate, r) => {
      footfall(d, rate, r, 0, 1, 0.6);
      let a = 0, b2 = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / rate, x = r() * 2 - 1;
        a += (x - a) * pole(1800, rate); b2 += (x - b2) * pole(300, rate);
        d[i] += (a - b2) * Math.pow(Math.min(1, t / 0.03), 2) * Math.exp(-t / 0.06) * 0.8;
      }
    });
    // Landing: both feet, one just after the other, heavy; a scuff as she takes the weight. No tone at all.
    case 'land': return make(ctx, 0.6, seed, (d, rate, r) => {
      footfall(d, rate, r, 0, 1, 1);
      footfall(d, rate, r, Math.floor(rate * (0.018 + r() * 0.02)), 0.85, 1);
      let a = 0, b2 = 0;
      const from = 0.05, len = 0.12 + r() * 0.08;
      for (let i = Math.floor(rate * from); i < d.length; i++) {
        const s = i / rate - from, x = r() * 2 - 1;
        a += (x - a) * pole(1600, rate); b2 += (x - b2) * pole(350, rate);
        d[i] += (a - b2) * (s / len) * Math.exp(1 - s / len) * 0.45;
      }
    });
    // A roll: clothes on concrete, shoulder, back and hip, then the feet again.
    case 'roll': return make(ctx, 1.1, seed, (d, rate, r) => {
      let a = 0, b2 = 0;
      const bumps = [0.05, 0.3, 0.55];
      for (let i = 0; i < d.length; i++) {
        const t = i / rate, x = r() * 2 - 1;
        a += (x - a) * pole(1100, rate); b2 += (x - b2) * pole(200, rate);
        let env = 0;
        for (const at of bumps) { const s = t - at; if (s > 0) env += (s / 0.05) * Math.exp(1 - s / 0.05) * 0.6 + Math.exp(-s / 0.18) * 0.25; }
        d[i] += (a - b2) * env;
      }
      footfall(d, rate, r, Math.floor(rate * 0.82), 0.7, 0.4);
    });
    // Knocked down: a body on the roof (or the air knocked out of her): heavy, dull, gritty.
    case 'bump': return make(ctx, 0.3, seed, (d, rate, r) => footfall(d, rate, r, 0, 1, 0.9));
    case 'slam': case 'concrete': case 'crash': return make(ctx, 0.7, seed, (d, rate, r) => {
      footfall(d, rate, r, 0, 1, 1.6);
      footfall(d, rate, r, Math.floor(rate * 0.07), 0.6, 1.2);
    });
    case 'hit': case 'hurt': return make(ctx, 0.3, seed, (d, rate, r) => {
      let lo = 0, mid = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / rate, x = r() * 2 - 1;
        lo += (x - lo) * pole(220, rate); mid += (x - mid) * pole(1200, rate);
        d[i] = lo * Math.exp(-t / 0.04) * 4 + mid * Math.exp(-t / 0.012) * 0.8 + (t < 0.002 ? x * 0.6 : 0);
      }
    });
    // A missile leaving the tube: the pop of the charge, then the motor's roaring hiss, brightening as it goes.
    case 'launch': return make(ctx, 1.3, seed, (d, rate, r) => {
      let lo = 0, a = 0, b2 = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / rate, x = r() * 2 - 1;
        lo += (x - lo) * pole(160, rate);
        const cut = 600 + 3500 * Math.min(1, t / 0.5);
        a += (x - a) * pole(cut, rate); b2 += (a - b2) * pole(250, rate);
        const motor = (a - b2) * Math.min(1, (t - 0.04) / 0.08) * (t > 0.04 ? 1 : 0) * Math.exp(-Math.max(0, t - 0.5) / 0.35);
        d[i] = lo * Math.exp(-t / 0.05) * 5 + x * Math.exp(-t / 0.006) * 0.8 + motor * 1.6;
      }
    });
    // A missile going off: a sharp crack, the heavy thump under it, and a long rumble rolling off the buildings.
    case 'boom': return make(ctx, 2.4, seed, (d, rate, r) => {
      let lo = 0, lo2 = 0, mid = 0, rum = 0;
      const deep = 55 + r() * 25;
      for (let i = 0; i < d.length; i++) {
        const t = i / rate, x = r() * 2 - 1;
        lo += (x - lo) * pole(deep * 2, rate); lo2 += (lo - lo2) * pole(deep * 2, rate);
        mid += (x - mid) * pole(1400, rate);
        rum += (x - rum) * pole(90 + 200 * Math.exp(-t / 0.3), rate);
        d[i] = x * Math.exp(-t / 0.008) * 0.9 + mid * Math.exp(-t / 0.06) * 1.2 + lo2 * Math.exp(-t / 0.25) * 14 + rum * Math.min(1, t / 0.08) * Math.exp(-t / 0.7) * 3;
      }
      for (const [ms, k] of [[110, 0.3], [260, 0.18], [480, 0.1]] as const) {
        const off = Math.floor((rate * ms) / 1000);
        let e = 0;
        for (let i = d.length - 1; i >= off; i--) { e += (d[i - off] - e) * 0.15; d[i] += e * k; }
      }
    });
    case 'shot': return make(ctx, 0.55, seed, (d, rate, r) => {
      // An energy bolt: a sharp crack, two detuned saws diving from high to low through a closing filter,
      // a little weight under them, and the crack's echo off the buildings.
      const top = 2400 + r() * 800, floor = 140 + r() * 60, drop = 0.03 + r() * 0.015, detune = 1.012 + r() * 0.01;
      let p1 = 0, p2 = 0, lp = 0, lp2 = 0, lo = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / rate, x = r() * 2 - 1;
        const f = floor + top * Math.exp(-t / drop);
        p1 = (p1 + f / rate) % 1; p2 = (p2 + (f * detune) / rate) % 1;
        const saw = (p1 * 2 - 1) + (p2 * 2 - 1);
        const cut = 700 + 7000 * Math.exp(-t / 0.06);
        lp += (saw - lp) * pole(cut, rate); lp2 += (lp - lp2) * pole(cut, rate);
        lo += (x - lo) * pole(180, rate);
        d[i] = lp2 * Math.exp(-t / 0.085) * 0.55 + x * Math.exp(-t / 0.004) * 0.7 + lo * Math.exp(-t / 0.05) * 2.5;
      }
      for (const [ms, k] of [[70, 0.28], [150, 0.12]] as const) {
        const off = Math.floor((rate * ms) / 1000);
        let e = 0;
        for (let i = d.length - 1; i >= off; i--) { e += (d[i - off] - e) * 0.25; d[i] += e * k; }
      }
    });
  }
}

/** Brown-ish noise, swelling and easing in gusts, that loops without a seam. `bright` lets more of the hiss through. */
function windLoop(ctx: AudioContext, seconds: number, bright: number, gusts: number): AudioBuffer {
  const rate = ctx.sampleRate, n = Math.floor(rate * seconds), fade = Math.floor(rate * 0.5);
  const b = ctx.createBuffer(2, n, rate);
  for (let c = 0; c < 2; c++) {
    const raw = new Float32Array(n + fade);
    let lp = 0;
    for (let i = 0; i < raw.length; i++) {
      lp += (Math.random() * 2 - 1 - lp) * bright;
      raw[i] = lp;
    }
    let peak = 0;
    for (const v of raw) peak = Math.max(peak, Math.abs(v));
    const d = b.getChannelData(c);
    for (let i = 0; i < n; i++) {
      // (The loop's end faded into its start, so it goes round without a click.)
      let v = raw[i];
      if (i < fade) { const k = i / fade; v = raw[i] * k + raw[n + i] * (1 - k); }
      // (The gusts: slow swells that come round a whole number of times a loop.)
      const t = i / n;
      const swell = 1 - gusts + gusts * (0.5 + 0.3 * Math.sin(2 * Math.PI * (2 * t + c * 0.2)) + 0.2 * Math.sin(2 * Math.PI * (5 * t + 0.3)));
      d[i] = (v / peak) * 0.8 * swell;
    }
  }
  return b;
}

/** Noise swept up through a filter and back: air rushing past. */
function whoosh(ctx: AudioContext, seconds: number, from: number, to: number, peakAt: number): AudioBuffer {
  const rate = ctx.sampleRate, n = Math.floor(rate * seconds);
  const b = ctx.createBuffer(1, n, rate), d = b.getChannelData(0);
  let lp = 0, lp2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const env = t < peakAt ? Math.pow(t / peakAt, 2) : Math.pow(1 - (t - peakAt) / (1 - peakAt), 2);
    const f = from + (to - from) * env;
    const k = 1 - Math.exp((-2 * Math.PI * f) / rate);
    lp += (Math.random() * 2 - 1 - lp) * k;
    lp2 += (lp - lp2) * k;
    d[i] = lp2 * env * 2.2;
  }
  return b;
}
