/** Sharpness steps for computers that cannot keep up, best first. */
const RATIOS = [1.5, 1, 0.75, 0.55];
const SLOW_FRAME = 1 / 38;
/** Opening a scene compiles shaders: those frames say nothing about the rest. */
const WARMUP_SECONDS = 0.8;
const JUDGE_SECONDS = 1;
/** Fewer pixels have to buy at least this much, or they are not the problem. */
const WORTH_IT = 0.85;

/** Gives up sharpness to stay smooth, but only when that is what helps. */
export class Pace {
  private step = 0;
  private warmup = WARMUP_SECONDS;
  private seconds = 0;
  private frames = 0;
  /** Seconds per frame before the last step down, while it is on trial. */
  private before: number | null = null;
  private settled = false;

  get ratio() {
    return RATIOS[this.step];
  }

  /** A new scene is judged on its own. Returns whether `ratio` changed. */
  restart(): boolean {
    const undone = this.before !== null;
    if (undone) this.step--;
    this.before = null;
    this.settled = false;
    this.warmup = WARMUP_SECONDS;
    this.seconds = this.frames = 0;
    return undone;
  }

  /** Takes the real time of a frame; returns whether `ratio` changed. */
  frame(elapsed: number): boolean {
    // The window was hidden, or the PC was busy with something else.
    if (elapsed > 0.5) return false;
    if (this.warmup > 0) {
      this.warmup -= elapsed;
      return false;
    }
    this.seconds += elapsed;
    this.frames++;
    if (this.seconds < JUDGE_SECONDS) return false;
    const pace = this.seconds / this.frames;
    this.seconds = this.frames = 0;

    const { before } = this;
    this.before = null;
    if (before !== null && pace > before * WORTH_IT) {
      this.step--;
      this.settled = true;
      return true;
    }
    if (this.settled || pace < SLOW_FRAME || this.step === RATIOS.length - 1) return false;
    this.before = pace;
    this.step++;
    return true;
  }
}
