/**
 * Wind and rain over the city can follow the weather or be picked by hand.
 * The slipstream of a glide and the turbulent roar of a dive follow her
 * speed, even after she pulls out.
 * Effects layer the takes in public/audio/ (see CREDITS.md) over sweeps,
 * scuffs and rumbles. Missing recordings have synthesized stand-ins.
 *
 * Browsers start audio only after the page is touched: `unlock()` is called on
 * the first key or click. Sound off (the options, or M) suspends it entirely.
 */

import type { Mode } from './flight';

export type Cue = 'jump' | 'rustle' | 'step' | 'land' | 'roll' | 'slide' | 'bump' | 'slam' | 'concrete' | 'shot' | 'boltImpact' | 'whiz' | 'hurt' | 'swing' | 'hit' | 'launch' | 'boom' | 'loot' | 'bow' | 'whistle' | 'balloon';
export const AMBIENT_SOUNDS = ['Auto', 'Wind', 'Rain', 'Off'] as const;
export type AmbientSound = typeof AMBIENT_SOUNDS[number];
export function validAmbientSound(value: unknown): value is AmbientSound {
  return AMBIENT_SOUNDS.some(name => name === value);
}

const LOOPS = ['bed', 'rain', 'rush', 'roar'] as const;
type Loop = typeof LOOPS[number];

const WIND_FILES = { bed: 'wind-loop', rush: 'wind-woosh-loop' } as const;

/** Each take loads once, including the ones shared by several effects. */
const takes = (name: string, n: number) => Array.from({ length: n }, (_, k) => `hl2-${name}-${k}.mp3`);
const TAKE_FILES: Partial<Record<Cue, string[]>> = {
  step: takes('step', 4),
  shot: takes('shot', 1),
  whiz: takes('whiz', 11),
  hurt: takes('hurt', 5),
  swing: takes('swing', 1),
  bump: takes('bump', 7),
  slam: takes('slam', 6),
  concrete: takes('concrete', 3),
  // Bundle the local Soundsnap take with the game when available.
  balloon: Object.values(import.meta.glob<string>('./balloon_hit_09_m.{wav,mp3}', {
    eager: true, query: '?inline', import: 'default',
  })),
};

/** The primary sound of each event. */
const LEVEL: Record<Cue, number> = {
  jump: 0.36, rustle: 0.16, step: 0.55, loot: 0.23, bow: 0.56, whistle: 0.18, balloon: 0.56,
  land: 0.48, roll: 0.22, slide: 0.17, bump: 0.42, slam: 0.53, concrete: 0.5,
  shot: 0.6, boltImpact: 0.65, whiz: 0.86, hurt: 0.73, swing: 0.5, hit: 0.8, launch: 0.55, boom: 0.92,
};

/** Short HL2SFX accents. Delays are relative to the event, in seconds. */
const LAYERS: Partial<Record<Cue, { cue: Cue; gain: number; rate: number; delay: number }[]>> = {
  land: [{ cue: 'step', gain: 0.4, rate: 0.94, delay: 0 }],
  roll: [{ cue: 'bump', gain: 0.3, rate: 1.15, delay: 0 }],
  launch: [{ cue: 'shot', gain: 0.46, rate: 0.62, delay: 0 }],
  boom: [{ cue: 'concrete', gain: 0.62, rate: 0.54, delay: 0.04 }],
};

/** How many takes of each sound made here (one picked at random each time). */
const TAKES: Partial<Record<Cue, number>> = { boom: 3, step: 8, jump: 4, rustle: 3, land: 3, shot: 4, boltImpact: 4, hit: 3, hurt: 2, bump: 3, slam: 2, balloon: 3 };

export interface Hearing {
  mode: Mode;
  /** Her speed through the air (m/s). */
  speed: number;
  /** How high she is over what's below her (m). */
  altitude: number;
  /** The air brake (0 to 1). */
  brake: number;
}

const clamp = (v: number) => Math.max(0, Math.min(1, v));

/** Levels are RMS amplitudes before filtering and the player's volume setting.
 * A steady glide is about 60 m/s. A long dive can carry her past 140 m/s. */
export function windMix(h: Hearing, ambient: AmbientSound = 'Auto', rainfall = 0) {
  const high = clamp(h.altitude / 800);
  const speed = h.mode === 'flying' || h.mode === 'air' || h.mode === 'mounted' ? h.speed : 0;
  const glide = clamp((speed - 10) / 70);
  const fast = clamp((speed - 35) / 115);
  const spread = clamp(h.brake) * glide;
  const rain = ambient === 'Auto' ? clamp(rainfall) : ambient === 'Rain' ? 1 : 0;
  const breeze = ambient === 'Auto' ? 1 - 0.7 * rain : ambient === 'Wind' ? 1 : 0;
  return {
    bed: { level: (0.044 + 0.034 * high) * breeze, hz: 900 + 1600 * high, rate: 1 },
    rain: { level: 0.052 * Math.sqrt(rain), hz: 4600 + 3800 * rain, rate: 1 },
    rush: { level: 0.1 * glide ** 0.8 + 0.035 * spread, hz: 650 + 4200 * glide, rate: 0.8 + 0.45 * glide },
    roar: { level: 0.24 * fast ** 0.85 + 0.035 * spread, hz: 1000 + 8500 * fast, rate: 0.78 + 0.58 * fast },
  };
}

export interface PlayOptions {
  /** Speed and pitch (1: as recorded). */
  rate?: number;
  /** Seconds from now. */
  delay?: number;
  /** 0 to 1: how far off it sounds (quieter in its highs). */
  far?: number;
  /** Where it starts, left (-1) to right (1), and where the pass ends. */
  pan?: number; panTo?: number;
  /** Its pitch at the end against the start (a Doppler drop as it goes past: under 1). */
  glide?: number;
}

export class Sound {
  private ctx: AudioContext | null = null;
  private mix!: GainNode;
  private master!: GainNode;
  private buffers = new Map<Cue, AudioBuffer[]>();
  private loops: Partial<Record<Loop, { gain: GainNode; filter: BiquadFilterNode; src: AudioBufferSourceNode; trim: GainNode }>> = {};
  private on = true;
  private unlocked = false;
  private level = 0.8;
  private paused = false;
  private voices = new Set<AudioBufferSourceNode>();
  /** When each cue last played (s, the audio clock), so none stutters; and the take last played, so none repeats. */
  private last = new Map<Cue, number>();
  private lastTake = new Map<Cue, number>();

  constructor(private readonly base: string) {}

  /** Opening the audio device and synthesizing the stereo wind can take several
   * frames. Do both during loading with the audio clock stopped. */
  prepare() {
    if (!this.on || this.ctx) return;
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    let ctx: AudioContext;
    // Some browsers require a gesture even to create the context. Retry on input.
    try { ctx = new Ctx({ latencyHint: 'interactive' }); } catch { return; }
    this.ctx = ctx;
    void ctx.suspend();
    // Leave the mix linear until a loud transient overlaps the wind. Feed
    // the shaper at one third level so peaks above 1 can round off smoothly.
    this.mix = ctx.createGain();
    this.mix.gain.value = 1 / 3;
    const limiter = ctx.createWaveShaper();
    limiter.curve = Float32Array.from({ length: 4097 }, (_, i) => {
      const x = 3 * (i / 2048 - 1);
      return Math.abs(x) <= 0.65 ? x : Math.sign(x) * (0.65 + 0.3 * Math.tanh((Math.abs(x) - 0.65) / 0.3));
    });
    this.master = ctx.createGain();
    this.master.gain.value = this.level;
    this.mix.connect(limiter).connect(this.master).connect(ctx.destination);
    for (const name of LOOPS) this.setLoop(name, synth(ctx, name, 0));
    void this.loadFiles();
    void this.prepareBursts(ctx);
  }

  /** Only a key or click may start playback. */
  unlock() {
    if (!this.on) return;
    this.prepare();
    if (!this.ctx) return;
    if (!this.unlocked) {
      this.unlocked = true;
      for (const name of LOOPS) this.loops[name]!.src.start();
    }
    this.apply();
  }

  /** Make the longest synthesized effects one idle period at a time. Playback
   * can still fill any missing take immediately, including on browsers without idle callbacks. */
  private async prepareBursts(ctx: AudioContext) {
    if (!window.requestIdleCallback) return;
    for (const cue of ['whistle', 'balloon', 'launch', 'boom', 'bow', 'jump', 'rustle', 'land', 'roll', 'hit', 'boltImpact', 'loot'] as const) {
      const takes = this.takesFor(cue);
      for (let i = 0; i < takes.length; i++) {
        await new Promise<void>(resolve => window.requestIdleCallback(() => resolve()));
        takes[i] ??= synth(ctx, cue, i);
      }
    }
  }

  /** Sound on or off, and the volume (0 to 1). */
  set(on: boolean, volume: number) {
    const enabling = on && !this.on;
    // Play continues while muted. Don't resume an old impact, queued
    // accent or dive when the player turns the sound back on.
    if (!on && this.on) this.reset();
    this.on = on; this.level = volume;
    if (enabling) { this.unlock(); return; }
    this.apply();
  }

  /** Cut the previous action while retaining loaded takes and ambience. */
  reset() {
    for (const src of this.voices) src.stop();
    this.voices.clear();
    this.last.clear();
    if (!this.ctx) return;
    for (const name of ['rush', 'roar'] as const) {
      const gain = this.loops[name]!.gain.gain;
      gain.cancelScheduledValues(this.ctx.currentTime);
      gain.setValueAtTime(0, this.ctx.currentTime);
    }
  }

  /** Paused, it's silent (and costs nothing). */
  pause(p: boolean) { this.paused = p; this.apply(); }

  private apply() {
    const ctx = this.ctx;
    if (!ctx || !this.unlocked) return;
    this.master.gain.setTargetAtTime(this.level, ctx.currentTime, 0.05);
    if (this.on && !this.paused) void ctx.resume();
    else void ctx.suspend();
  }

  /** Follow the weather and her speed without restarting any loops. */
  update(h: Hearing, ambient: AmbientSound, rainfall: number) {
    const ctx = this.ctx;
    if (!ctx || !this.on || this.paused || ctx.state !== 'running') return;
    const t = ctx.currentTime, wind = windMix(h, ambient, rainfall);
    for (const name of LOOPS) {
      const { gain, filter, src } = this.loops[name]!;
      const { level, hz, rate } = wind[name];
      const background = name === 'bed' || name === 'rain';
      const smooth = background ? 0.32 : level === 0 ? 0.06 : 0.14;
      gain.gain.setTargetAtTime(level, t, smooth);
      filter.frequency.setTargetAtTime(hz, t, smooth);
      if (!background) src.playbackRate.setTargetAtTime(rate, t, 0.24);
    }
  }

  /** An effect, once (gain on top of its own level). */
  play(cue: Cue, gain = 1, o: PlayOptions = {}) {
    const ctx = this.ctx;
    // Queue even the first cue while resume() is still in flight.
    if (!ctx || !this.unlocked || !this.on || this.paused || gain <= 0.01) return;
    const t = ctx.currentTime + (o.delay ?? 0);
    // A queued accent mustn't suppress the next real contact. In a
    // roll the shoulder and hip can be just one frame apart.
    if (!o.delay) {
      const gap = cue === 'bump' ? 0.02 : 0.05;
      if (t - (this.last.get(cue) ?? -1) < gap) return;
      this.last.set(cue, t);
    }
    this.voice(cue, LEVEL[cue] * gain, t, o);
    for (const layer of LAYERS[cue] ?? []) {
      this.voice(layer.cue, layer.gain * gain, t + layer.delay, { ...o, rate: (o.rate ?? 1) * layer.rate });
    }
  }

  private takesFor(cue: Cue) {
    let takes = this.buffers.get(cue);
    if (!takes) {
      takes = new Array<AudioBuffer>(TAKES[cue] ?? 1);
      this.buffers.set(cue, takes);
    }
    return takes;
  }

  private voice(cue: Cue, gain: number, t: number, o: PlayOptions) {
    const ctx = this.ctx!;
    const takes = this.takesFor(cue);
    // (A different take from the last, where there's more than one.)
    let take = Math.floor(Math.random() * takes.length);
    if (takes.length > 1 && take === this.lastTake.get(cue)) take = (take + 1) % takes.length;
    this.lastTake.set(cue, take);
    const src = ctx.createBufferSource();
    src.buffer = takes[take] ??= synth(ctx, cue, take);
    src.playbackRate.value = (o.rate ?? 1) * (0.94 + Math.random() * 0.12);
    const g = ctx.createGain();
    g.gain.value = gain;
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
      if (o.panTo !== undefined) {
        // Cross the listener during the pass, not halfway through its echo.
        const sweep = Math.min(0.065, takes[take].duration) / src.playbackRate.value;
        p.pan.linearRampToValueAtTime(o.panTo, t + sweep);
      }
      out = out.connect(p);
    }
    if (o.glide) {
      const r0 = src.playbackRate.value;
      src.playbackRate.setValueAtTime(r0, t);
      src.playbackRate.exponentialRampToValueAtTime(r0 * o.glide, t + takes[take].duration / r0);
    }
    out.connect(g).connect(this.mix);
    this.voices.add(src);
    src.onended = () => this.voices.delete(src);
    src.start(t);
  }

  private setLoop(name: Loop, buffer: AudioBuffer) {
    const ctx = this.ctx!, old = this.loops[name];
    const filter = old?.filter ?? ctx.createBiquadFilter();
    const gain = old?.gain ?? ctx.createGain();
    if (!old) {
      filter.type = 'lowpass';
      filter.frequency.value = 1000;
      gain.gain.value = 0;
      filter.connect(gain).connect(this.mix);
    }
    // The two recordings differ by 16 dB. Match their average power to the
    // generated wind so a successful download can't take the rush away.
    let energy = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < d.length; i++) energy += d[i] * d[i];
    }
    const rms = Math.sqrt(energy / (buffer.length * buffer.numberOfChannels));
    const trim = ctx.createGain();
    const t = ctx.currentTime;
    const scale = 1 / Math.max(0.01, rms);
    trim.gain.value = scale;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.connect(trim).connect(filter);
    if (old && this.unlocked) {
      src.playbackRate.value = old.src.playbackRate.value;
      trim.gain.setValueAtTime(0, t);
      trim.gain.linearRampToValueAtTime(scale, t + 0.18);
      old.trim.gain.setValueAtTime(old.trim.gain.value, t);
      old.trim.gain.linearRampToValueAtTime(0, t + 0.18);
      old.src.stop(t + 0.18);
    } else if (old) {
      // A recording arrived before the first input. Nothing to crossfade.
      old.src.disconnect();
      old.trim.disconnect();
    }
    if (this.unlocked) src.start(t);
    this.loops[name] = { gain, filter, src, trim };
  }

  /** The files, each in place of what was made for it as it arrives. */
  private async loadFiles() {
    const ctx = this.ctx!;
    const decode = async (file: string) => {
      try {
        const res = await fetch(file.startsWith('data:') ? file : `${this.base}audio/${file}`);
        // (Vite's dev server answers a missing file with the page: not audio.)
        if (!res.ok || (res.headers.get('content-type') ?? '').includes('text/html')) return null;
        return await ctx.decodeAudioData(await res.arrayBuffer());
      } catch { return null; }
    };
    const wind = (Object.keys(WIND_FILES) as (keyof typeof WIND_FILES)[]).map(async (name) => {
      const file = WIND_FILES[name];
      const buffer = await decode(file + '.ogg') ?? await decode(file + '.mp3');
      if (buffer) this.setLoop(name, buffer);
    });
    const effects = (Object.keys(TAKE_FILES) as Cue[]).map(async (name) => {
      const takes = await Promise.all(TAKE_FILES[name]!.map(decode));
      const got = takes.filter((b): b is AudioBuffer => !!b);
      if (got.length) this.buffers.set(name, got.map(b => prepareTake(ctx, name, b)));
    });
    await Promise.all([...wind, ...effects]);
  }
}

/** Cut the lead-in on contact sounds. Some takes have a quiet shuffle
 * more than 100 ms before the impact. Measure short windows so a single
 * stray sample doesn't set the start. Keep the windup of a swing intact. */
function prepareTake(ctx: AudioContext, cue: Cue, buffer: AudioBuffer) {
  const rate = buffer.sampleRate;
  const block = Math.round(rate * 0.004);
  const power = new Float32Array(Math.ceil(buffer.length / block));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) power[Math.floor(i / block)] += d[i] * d[i];
  }
  const peak = Math.max(...power);
  const attack = power.findIndex(v => v >= 0.42 * peak);
  const start = cue === 'swing' ? 0 : cue === 'whiz'
    ? Math.max(0, power.indexOf(peak) * block - Math.round(0.025 * rate))
    : Math.max(0, (attack - 1) * block);
  // The longer step recordings include another scuff well into the next stride.
  const length = Math.min(buffer.length - start, cue === 'step' ? Math.round(0.18 * rate) : Infinity);
  const take = start || length < buffer.length ? ctx.createBuffer(buffer.numberOfChannels, length, rate) : buffer;
  if (take !== buffer) {
    for (let c = 0; c < take.numberOfChannels; c++) {
      const d = take.getChannelData(c);
      d.set(buffer.getChannelData(c).subarray(start, start + length));
      if (start) for (let i = 0; i < Math.min(block, length); i++) d[i] *= i / block;
      if (length + start < buffer.length) {
        const fade = Math.min(8 * block, length);
        for (let i = 0; i < fade; i++) d[length - 1 - i] *= i / fade;
      }
    }
  }
  normalizePeak(take);
  return take;
}

// --- Made here ---

/** A little random generator per take, so each take is its own but the same every time. */
function rng(seed: number) {
  let s = (seed * 2654435761 + 1013904223) >>> 0;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) / 4294967296); };
}

/** Apply the same trim to both channels to preserve the stereo image. */
function normalizePeak(buffer: AudioBuffer) {
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
  }
  const scale = 0.9 / Math.max(0.1, peak);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i++) d[i] *= scale;
  }
}

/** A buffer of `seconds`, filled by `fill(out, rate, random)`, then brought to a common peak. */
function make(ctx: AudioContext, seconds: number, seed: number, fill: (d: Float32Array, rate: number, r: () => number) => void): AudioBuffer {
  const rate = ctx.sampleRate, b = ctx.createBuffer(1, Math.floor(rate * seconds), rate), d = b.getChannelData(0);
  fill(d, rate, rng(seed));
  normalizePeak(b);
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
    case 'whistle': return make(ctx, 0.78, seed, (d, rate, r) => {
      // A short rising note, a breath, then a longer call bending down.
      let phase = 0, breath = 0;
      const air = pole(2800, rate);
      for (let i = 0; i < d.length; i++) {
        const second = i / rate > 0.29;
        const t = i / rate - (second ? 0.29 : 0);
        const duration = second ? 0.48 : 0.24;
        if (t >= duration) continue;
        const u = t / duration;
        const hz = second ? 2320 - 375 * Math.exp(-27 * u) - 790 * u ** 2 : 1490 + 720 * Math.sin(u * 1.8);
        breath += air * (2 * r() - 1 - breath);
        phase += 2 * Math.PI / rate * (hz + 14 * Math.sin(t * 36) + 52 * breath);
        const envelope = Math.min(1, t / 0.032) * Math.min(1, (duration - t) / 0.075);
        d[i] = envelope * (Math.sin(phase) + 0.06 * Math.sin(2 * phase) + 0.16 * breath);
      }
    });
    case 'balloon': return make(ctx, 0.32, seed, (d, rate, r) => {
      // A soft slap excites the stretched skin. Its pitch drops as the
      // balloon springs back, with a little wobble in the hollow note.
      const pitch = 130 + 18 * r(), filter = pole(2600, rate);
      let phase = 0, slap = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / rate;
        slap += filter * (2 * r() - 1 - slap);
        const hz = pitch + 195 * Math.exp(-50 * t) + 35 * Math.sin(92 * t) * Math.exp(-16 * t);
        phase += 2 * Math.PI * hz / rate;
        const skin = 0.53 * Math.sin(1.59 * phase) + 0.28 * Math.sin(2.14 * phase);
        d[i] = Math.min(1, t / 0.0015) * (1.6 * slap * Math.exp(-110 * t)
          + Math.sin(phase) * Math.exp(-21 * t) + skin * Math.exp(-32 * t));
      }
    });
    case 'bow': return make(ctx, 0.38, seed, (d, rate, r) => {
      // A short snap and a plucked note that drops as it rings out.
      for (let i = 0; i < d.length; i++) {
        const t = i / rate, phase = 2 * Math.PI * (172 * t - 1.8 * Math.exp(-53 * t));
        d[i] = (2 * r() - 1) * Math.exp(-84 * t) + Math.sin(phase) * Math.exp(-19 * t)
          + 0.42 * Math.sin(phase * 3.04) * Math.exp(-31 * t);
      }
    });
    case 'loot': return make(ctx, 0.85, seed, (d, rate, r) => {
      // Latch click, then two notes as the loot rises.
      for (let i = 0; i < d.length; i++) {
        const t = i / rate;
        d[i] = (2 * r() - 1) * Math.exp(-120 * t);
        for (const [start, hz] of [[0.2, 660], [0.33, 990]]) {
          const u = t - start;
          if (u > 0) d[i] += Math.sin(2 * Math.PI * hz * u) * Math.exp(-9 * u);
        }
      }
    });
    case 'bed': return windLoop(ctx, 4, 140, 0.35);
    case 'rain': return rainLoop(ctx);
    case 'rush': return windLoop(ctx, 3, 480, 0.15);
    case 'roar': return windLoop(ctx, 9, 260, 0.2, true);
    case 'swing': return whoosh(ctx, 0.16, 900, 5000, 0.33);
    // (A bolt going by: a quick, bright rush, loudest as it passes.)
    case 'whiz': return whoosh(ctx, 0.2, 1500, 6000, 0.14);
    case 'step': return make(ctx, 0.3, seed, (d, rate, r) => footfall(d, rate, r, 0, 1, 0.2 + r() * 0.2));
    case 'jump': {
      const air = whoosh(ctx, 0.32, 150, 560, 0.18);
      normalizePeak(air);
      return air;
    }
    case 'rustle': return make(ctx, 0.23, seed, (d, rate, r) => {
      const body = pole(340 + 100 * r(), rate), mid = pole(1100 + 400 * r(), rate);
      let b = 0, c = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / rate, x = r() * 2 - 1;
        b += body * (x - b); c += mid * (x - c);
        const cloth = (c - b) * (t / 0.053) ** 2 * Math.exp(2 - 2 * t / 0.053);
        d[i] = 0.55 * cloth * clamp(t / 0.002) * clamp((0.23 - t) / 0.05);
      }
    });
    // Landing: both feet, one just after the other, heavy; a scuff as she takes the weight. No tone at all.
    case 'land': return make(ctx, 0.32, seed, (d, rate, r) => {
      footfall(d, rate, r, 0, 1, 1);
      footfall(d, rate, r, Math.floor(rate * (0.018 + r() * 0.02)), 0.85, 1);
      let a = 0, b2 = 0;
      const from = 0.025, len = 0.045 + r() * 0.02;
      for (let i = Math.floor(rate * from); i < d.length; i++) {
        const s = i / rate - from, x = r() * 2 - 1;
        a += (x - a) * pole(1600, rate); b2 += (x - b2) * pole(350, rate);
        d[i] += (a - b2) * (s / len) * Math.exp(1 - s / len) * 0.4 * clamp((0.32 - i / rate) / 0.04);
      }
    });
    // A roll decays after impact. A slide crossfades consecutive scrapes.
    case 'slide': case 'roll': return make(ctx, 0.31, seed, (d, rate, r) => {
      let a = 0, b2 = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / rate, x = r() * 2 - 1;
        a += (x - a) * pole(1100, rate); b2 += (x - b2) * pole(200, rate);
        d[i] = (a - b2) * Math.sin(Math.PI * i / d.length) * (name === 'slide' ? 1 : Math.exp(-t / 0.2));
      }
    });
    // Knocked down: a body on the roof (or the air knocked out of her): heavy, dull, gritty.
    case 'bump': return make(ctx, 0.3, seed, (d, rate, r) => footfall(d, rate, r, 0, 1, 0.9));
    case 'slam': case 'concrete': return make(ctx, 0.7, seed, (d, rate, r) => {
      footfall(d, rate, r, 0, 1, 1.6);
      footfall(d, rate, r, Math.floor(rate * 0.07), 0.6, 1.2);
    });
    // The robots' armour gives a low knock and a brief, damped metal ring.
    // Vary the plate resonances independently so repeated hits don't play a tune.
    case 'hit': return make(ctx, 0.24, seed, (d, rate, r) => {
      const body = pole(280, rate), edge = pole(3900, rate);
      let low = 0, high = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / rate, x = r() * 2 - 1;
        low += (x - low) * body; high += (x - high) * edge;
        d[i] = 4 * low * Math.exp(-t / 0.035) + (high - low) * Math.exp(-t / 0.009);
      }
      for (const [hz, level, decay] of [[165, 0.4, 0.026], [470, 0.19, 0.021], [1160, 0.13, 0.042], [2670, 0.1, 0.025]]) {
        const step = 2 * Math.PI * hz * (0.9 + 0.2 * r()) / rate;
        for (let i = 0; i < d.length; i++) d[i] += level * Math.sin(i * step) * Math.exp(-i / (rate * decay));
      }
    });
    case 'hurt': return make(ctx, 0.3, seed, (d, rate, r) => {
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
    // A sharp snap against the surface, a falling electric chirp and a short hiss.
    case 'boltImpact': return make(ctx, 0.22, seed, (d, rate, r) => {
      const body = pole(420, rate), edge = pole(5200, rate), pitch = 850 + 400 * r();
      let low = 0, high = 0, phase = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / rate, x = r() * 2 - 1;
        low += (x - low) * body; high += (x - high) * edge;
        phase += 2 * Math.PI * (pitch + 2300 * Math.exp(-t / 0.016)) / rate;
        const snap = x * Math.exp(-t / 0.004) + 3 * low * Math.exp(-t / 0.024);
        d[i] = snap + 0.38 * Math.sin(phase) * Math.exp(-t / 0.031) + (high - low) * Math.exp(-t / 0.043);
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

/** A wash of distant rain with individual drops striking the roof and leaves.
 * Synthesize once during loading so a downpour costs one looping voice. */
function rainLoop(ctx: AudioContext): AudioBuffer {
  const rate = 24000, seconds = 17, n = seconds * rate;
  const buffer = ctx.createBuffer(2, n, rate);
  const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
  const r = rng(2731);
  const bass = pole(110, rate), mid = pole(780, rate), top = pole(5300, rate);
  for (const d of [left, right]) {
    let low = 0, body = 0, spray = 0;
    // Warm the filters with the last few milliseconds of the same noise.
    for (let i = 0; i < n; i++) d[i] = 2 * r() - 1;
    for (let i = -480; i < n; i++) {
      const x = d[i < 0 ? i + n : i];
      low += bass * (x - low);
      body += mid * (x - body);
      spray += top * (x - spray);
      if (i >= 0) d[i] = 0.23 * (body - low) + 0.09 * (spray - body);
    }
  }
  // Larger drops are rarer, lower and longer. Keep the brief splash and
  // the hollow tap in the same place in stereo. Wrap tails across the seam.
  for (let drop = 0; drop < seconds * 165; drop++) {
    const at = Math.floor(r() * n), pan = r(), size = r() ** 5;
    const level = 0.035 + 0.36 * size;
    const l = level * Math.sqrt(1 - pan), rr = level * Math.sqrt(pan);
    const tone = (600 + r() * 3100) / (1 + 1.6 * size);
    const step = 2 * Math.PI * tone / rate;
    const decay = Math.exp(-1 / (rate * (0.002 + 0.006 * size)));
    const cutoff = pole(2400 + r() * 5600, rate);
    let splash = 0, envelope = 1, phase = 0;
    for (let i = 0; envelope > 0.002; i++) {
      const j = (at + i) % n;
      splash += cutoff * (2 * r() - 1 - splash);
      phase += step * (1 - 0.22 * envelope);
      const v = envelope * Math.min(1, i / 9) * (splash + 0.36 * Math.sin(phase) * envelope);
      left[j] += l * v;
      right[j] += rr * v;
      envelope *= decay;
    }
  }
  return buffer;
}

/**
 * Stereo wind. The fast layer has a low buffeting sound and a wider band
 * of hiss that breaks up in short, irregular gusts around each ear.
 */
function windLoop(ctx: AudioContext, seconds: number, cutoff: number, gusts: number, turbulent = false): AudioBuffer {
  // The highest cutoff is 9.5 kHz. Keep synthesis on the first input light.
  const rate = 24000, n = rate * seconds, fade = rate / 2;
  const b = ctx.createBuffer(2, n, rate);
  const low = pole(cutoff, rate), sub = pole(55, rate), high = pole(2300, rate), flutter = pole(9, rate);
  for (let c = 0; c < 2; c++) {
    const raw = new Float32Array(n + fade);
    const random = rng(seconds * 13 + c);
    let body = 0, rumble = 0, hiss = 0, gust = 0;
    for (let i = 0; i < raw.length; i++) {
      const x = random() * 2 - 1;
      body += (x - body) * low;
      rumble += (body - rumble) * sub;
      let v = body - rumble;
      if (turbulent) {
        hiss += (x - hiss) * high;
        gust += (random() * 2 - 1 - gust) * flutter;
        const pressure = Math.max(-0.5, Math.min(0.5, gust * 6));
        v = v * (1 + pressure) + (hiss - body) * (0.21 + 0.13 * pressure);
      }
      raw[i] = v;
    }
    const d = b.getChannelData(c);
    for (let i = 0; i < n; i++) {
      // (The loop's end faded into its start, so it goes round without a click.)
      let v = raw[i];
      if (i < fade) { const k = i / fade; v = raw[i] * Math.sqrt(k) + raw[n + i] * Math.sqrt(1 - k); }
      // (The gusts: slow swells that come round a whole number of times a loop.)
      const t = i / n;
      const swell = 1 - gusts + gusts * (0.5 + 0.3 * Math.sin(2 * Math.PI * (2 * t + c * 0.2)) + 0.2 * Math.sin(2 * Math.PI * (5 * t + 0.3)));
      d[i] = v * swell;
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
