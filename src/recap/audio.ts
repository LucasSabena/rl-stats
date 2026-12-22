import bass from "@/assets/recap/audio/bass.opus?url";
import beat from "@/assets/recap/audio/beat.opus?url";
import boost from "@/assets/recap/audio/boost.opus?url";
import goal from "@/assets/recap/audio/goal.opus?url";
import hit from "@/assets/recap/audio/hit.opus?url";
import lead from "@/assets/recap/audio/lead.opus?url";
import pad from "@/assets/recap/audio/pad.opus?url";
import pop from "@/assets/recap/audio/pop.opus?url";
import right from "@/assets/recap/audio/right.opus?url";
import tick from "@/assets/recap/audio/tick.opus?url";
import whoosh from "@/assets/recap/audio/whoosh.opus?url";
import wrong from "@/assets/recap/audio/wrong.opus?url";

/** Have to match `scripts/recap/music.py`. */
export const BEAT_SECONDS = 60 / 124;
const LOOP_SECONDS = 16 * 4 * BEAT_SECONDS;

const STEMS = { pad, beat, bass, lead };
const EFFECTS = { boost, goal, hit, pop, right, tick, whoosh, wrong };

export type Stem = keyof typeof STEMS;
export type Effect = keyof typeof EFFECTS;
/** Volume of each layer, 0-1. Whatever is missing is silent. */
export type Mix = Partial<Record<Stem, number>>;

const MASTER = 0.72;

/**
 * The soundtrack: four stems of one loop running in lockstep, brought in and
 * out as the story moves, plus one-shot effects. Every failure ends in
 * silence, never in a broken recap.
 */
export class Soundtrack {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private gains = new Map<Stem, GainNode>();
  private buffers = new Map<Effect, AudioBuffer>();
  private startedAt = 0;
  private mix: Mix = {};
  private mutedState = false;
  private engine: { source: AudioBufferSourceNode; gain: GainNode } | null = null;

  /** Has to be called from a click or a key press: browsers insist. */
  async start(): Promise<void> {
    if (this.context) {
      await this.context.resume().catch(() => undefined);
      return;
    }
    try {
      const context = new AudioContext({ latencyHint: "interactive" });
      this.context = context;
      const limiter = context.createDynamicsCompressor();
      limiter.threshold.value = -9;
      limiter.ratio.value = 6;
      limiter.connect(context.destination);
      this.master = context.createGain();
      this.master.gain.value = this.mutedState ? 0 : MASTER;
      this.master.connect(limiter);
      this.filter = context.createBiquadFilter();
      this.filter.type = "lowpass";
      this.filter.frequency.value = 20_000;
      this.filter.connect(this.master);

      const load = async (url: string) => {
        const response = await fetch(url);
        return context.decodeAudioData(await response.arrayBuffer());
      };
      const effects = Object.entries(EFFECTS).map(async ([name, url]) => {
        this.buffers.set(name as Effect, await load(url));
      });
      const stems = await Promise.all(
        Object.entries(STEMS).map(async ([name, url]) => [name as Stem, await load(url)] as const),
      );
      if (this.context !== context) return;

      this.startedAt = context.currentTime + 0.06;
      for (const [name, buffer] of stems) {
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.loopEnd = LOOP_SECONDS;
        const gain = context.createGain();
        gain.gain.value = 0;
        source.connect(gain).connect(this.filter);
        source.start(this.startedAt);
        this.gains.set(name, gain);
      }
      this.setMix(this.mix, 0.8);
      await Promise.all(effects);
    } catch (error) {
      console.warn("[recap] no sound", error);
    }
  }

  setMix(mix: Mix, seconds = 0.45) {
    this.mix = mix;
    const { context } = this;
    if (!context) return;
    for (const [name, gain] of this.gains) {
      gain.gain.cancelScheduledValues(context.currentTime);
      gain.gain.setTargetAtTime(mix[name] ?? 0, context.currentTime, seconds / 3);
    }
  }

  /** Holds the music behind a door while a question waits for its answer. */
  setTension(on: boolean) {
    const { context, filter } = this;
    if (!context || !filter) return;
    filter.frequency.cancelScheduledValues(context.currentTime);
    filter.frequency.setTargetAtTime(on ? 420 : 20_000, context.currentTime, on ? 0.18 : 0.05);
  }

  play(name: Effect, { volume = 1, rate = 1 } = {}) {
    const { context, master } = this;
    const buffer = this.buffers.get(name);
    if (!context || !master || !buffer || context.state !== "running") return;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const gain = context.createGain();
    gain.gain.value = volume;
    source.connect(gain).connect(master);
    source.start();
  }

  /** The roar of the boost, 0 to stop it. */
  setBoost(level: number) {
    const { context, master } = this;
    const buffer = this.buffers.get("boost");
    if (!context || !master || !buffer) return;
    if (level > 0 && !this.engine) {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const gain = context.createGain();
      gain.gain.value = 0;
      source.connect(gain).connect(master);
      source.start();
      this.engine = { source, gain };
    }
    if (!this.engine) return;
    const { source, gain } = this.engine;
    gain.gain.setTargetAtTime(level * 0.4, context.currentTime, 0.05);
    source.playbackRate.setTargetAtTime(0.75 + level * 0.6, context.currentTime, 0.08);
    if (level === 0) {
      source.stop(context.currentTime + 0.4);
      this.engine = null;
    }
  }

  /** 1 on the beat, falling to 0 before the next one. */
  pulse(): number {
    const { context } = this;
    if (!context || this.gains.size === 0 || context.state !== "running") return 0;
    const elapsed = context.currentTime - this.startedAt;
    if (elapsed < 0) return 0;
    return Math.exp((-(elapsed % BEAT_SECONDS) / BEAT_SECONDS) * 4) * (this.mix.beat ?? 0);
  }

  get muted() {
    return this.mutedState;
  }

  setMuted(muted: boolean) {
    this.mutedState = muted;
    if (this.context && this.master) {
      this.master.gain.setTargetAtTime(muted ? 0 : MASTER, this.context.currentTime, 0.04);
    }
  }

  setPaused(paused: boolean) {
    const { context } = this;
    if (!context || context.state === "closed") return;
    void (paused ? context.suspend() : context.resume()).catch(() => undefined);
  }

  /** Fades out before closing: a hard stop clicks. */
  dispose() {
    const { context, master } = this;
    this.context = null;
    if (!context) return;
    master?.gain.setTargetAtTime(0, context.currentTime, 0.12);
    window.setTimeout(() => void context.close().catch(() => undefined), 600);
  }
}
