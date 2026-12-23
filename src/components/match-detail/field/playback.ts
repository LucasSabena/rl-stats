import type { MatchView } from "./view2d";

interface Listeners {
  /** After drawing each frame. */
  frame: (t: number) => void;
  /** It got to the end by itself. */
  end: () => void;
}

/** Moves the match forward. Draws only when there is something new to show. */
export class Playback {
  /** Sample being shown, with decimals. */
  time = 0;
  speed = 1;
  private playing = false;
  private visible = true;
  private frame = 0;
  private last: number | null = null;
  private view: MatchView | null = null;

  constructor(
    private readonly samples: number,
    private readonly hz: number,
    private readonly on: Listeners,
  ) {}

  show(view: MatchView | null) {
    this.view = view;
    this.refresh();
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    if (visible) this.refresh();
    else this.stop();
  }

  setPlaying(playing: boolean) {
    if (playing && this.time >= this.samples - 1) this.time = 0;
    this.playing = playing;
    this.refresh();
  }

  seek(t: number) {
    this.time = Math.min(Math.max(t, 0), this.samples - 1);
    this.refresh();
  }

  refresh() {
    if (this.visible && !this.frame) this.frame = requestAnimationFrame(this.tick);
  }

  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.last = null;
  }

  private readonly tick = (now: number) => {
    this.frame = 0;
    const elapsed = this.last === null ? 1 / 60 : Math.max(0, (now - this.last) / 1000);
    if (this.playing) {
      // A window that was asleep goes on from where it was.
      this.time += Math.min(elapsed, 0.1) * this.hz * this.speed;
      if (this.time >= this.samples - 1) {
        this.time = this.samples - 1;
        this.playing = false;
        this.on.end();
      }
    }
    const settling = this.view?.draw(this.time, elapsed) ?? false;
    this.on.frame(this.time);
    this.last = now;
    if (this.playing || settling) this.refresh();
    else this.last = null;
  };
}
