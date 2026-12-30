/** Adapt the drawing buffer to sustained frame times. A slow opening view
 * should not become the target for the rest of the flight. */
export class FramePace {
  private seconds = 0;
  private frames = 0;
  private late = 0;
  private good = 0;
  private sinceRaise = Infinity;
  private hold = 0;
  private beforeDrop = 0;
  private trial = 0;
  private retry = 0;
  private overloaded = 0;
  private slowTime = 0;

  constructor(private readonly allowHalfScale = false) {}

  /** Return a new pixel ratio only when it's worth rebuilding the buffers. */
  sample(dt: number, ratio: number, limit: number): number {
    if (dt <= 0 || !Number.isFinite(dt)) return ratio;
    // A tab switch is one sample, but a GPU stuck below four FPS
    // needs to be able to leave its starting resolution.
    if (this.allowHalfScale) dt = Math.min(0.125, dt);
    else if (dt > 0.25) return ratio;
    // Soar2 can spend most of a frame supersampling a large display.
    // After six consecutive misses below 24 Hz, estimate the area that
    // fits a 45 Hz budget. Do it in one allocation, keeping at least 1x.
    // The slower path below still controls any sub-native reduction.
    if (this.allowHalfScale && ratio > 1 && dt > 1 / 24) {
      this.slowTime += dt;
      if (++this.overloaded >= 6) {
        const scale = Math.sqrt(this.overloaded / (45 * this.slowTime));
        this.slowTime = this.overloaded = 0;
        this.frames = this.seconds = this.late = this.good = 0;
        if (this.sinceRaise < 8) this.hold = 180;
        return Math.max(1, Math.round(8 * ratio * scale) / 8);
      }
    } else {
      this.slowTime = this.overloaded = 0;
    }
    this.frames++;
    this.seconds += dt;
    if (this.seconds < 0.5) return ratio;

    const elapsed = this.seconds, mean = elapsed / this.frames;
    this.frames = this.seconds = 0;
    this.sinceRaise += elapsed;
    this.hold -= elapsed;
    this.retry -= elapsed;
    this.late = mean > 1 / 45 ? this.late + 1 : 0;
    this.good = mean < 1 / 55 ? this.good + elapsed : 0;

    // A capped display or a CPU bottleneck can keep frame times unchanged
    // even below one pixel per CSS pixel. Restore full size in that case.
    if (this.beforeDrop > 0) {
      if (ratio !== 0.75 || limit < 1 || mean < this.beforeDrop * 0.95) {
        this.beforeDrop = 0;
      } else if (++this.trial >= 4) {
        this.beforeDrop = this.late = 0;
        this.retry = 30;
        return 1;
      }
    }

    // Keep the 30 Hz cap test above. Only use the emergency scale
    // after sustained frames much slower than that cap.
    if (this.allowHalfScale && this.late >= 2 && mean > 1 / 23 && ratio > 0.5 && ratio <= 1) {
      if (this.sinceRaise < 8) this.hold = 180;
      this.late = this.good = this.beforeDrop = 0;
      return Math.max(0.5, ratio - 0.25);
    }
    if (this.late >= 2 && ratio > 0.75 && (ratio > 1 || this.retry <= 0)) {
      if (this.sinceRaise < 8) this.hold = 180;
      this.slowTime = this.overloaded = 0;
      this.late = this.good = 0;
      if (ratio > 1) return Math.max(1, ratio - (mean > 1 / 30 ? 0.5 : 0.25));
      this.beforeDrop = mean;
      this.trial = 0;
      return 0.75;
    }
    if (this.good >= 8 && ratio < limit && this.hold <= 0) {
      this.sinceRaise = this.good = 0;
      return Math.min(limit, ratio + 0.25);
    }
    return ratio;
  }
}
