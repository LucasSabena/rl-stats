/** Unlike `Team`, always one of the two. */
export type Side = 0 | 1;

export type MomentKind = "goal" | "shot" | "save" | "epicSave" | "assist" | "demo";

export interface Moment {
  kind: MomentKind;
  /** Sample it happened at. */
  at: number;
  /** Position in `players`; null when nobody knows. */
  player: number | null;
  team: Side;
  /** Only when it is not one of `players`. */
  name?: string;
}

export interface TrackPlayer {
  id: string;
  name: string;
  team: Side;
}

type Samples = ArrayLike<number>;
export type Path = [Samples, Samples, Samples];

export interface CarPath {
  place: Path;
  /** Quaternion, x y z w, from -256 to 256. */
  turn: [Samples, Samples, Samples, Samples];
  /** 0-100, -1 while there is no car. */
  boost: Samples;
  boosting: Samples;
}

/** Somebody hitting the ball, when that is all there is to know. */
export interface Touch {
  at: number;
  name: string;
  team: Side;
}

/** Where everything was, sample by sample, in game units. */
export interface Track {
  /** Samples a second. */
  hz: number;
  samples: number;
  /** Samples where a round starts: what came before is another moment. */
  cuts: number[];
  /** Sample the overtime started at. */
  overtime: number | null;
  players: TrackPlayer[];
  events: Moment[];
  clock: Samples;
  ball: Path;
  /** One for each player. */
  cars: CarPath[];
  /** Without a replay there are no cars, only who touched the ball. */
  touches: Touch[] | null;
}

const SHARED = 4;
const PER_PLAYER = 9;

/** Reads what `get_match_track` answers. Null when the match has no replay. */
export function parseTrack(data: ArrayBuffer): Track | null {
  if (data.byteLength < 4) return null;
  const length = new DataView(data).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, length))) as Omit<
    Track,
    "clock" | "ball" | "cars" | "touches"
  >;
  const { samples, players } = header;
  const channel = (index: number) => new Int16Array(data, 4 + length + index * samples * 2, samples);
  return {
    ...header,
    clock: channel(0),
    ball: [channel(1), channel(2), channel(3)],
    cars: players.map((_, player) => {
      const first = SHARED + player * PER_PLAYER;
      return {
        place: [channel(first), channel(first + 1), channel(first + 2)],
        turn: [channel(first + 3), channel(first + 4), channel(first + 5), channel(first + 6)],
        boost: channel(first + 7),
        boosting: channel(first + 8),
      };
    }),
    touches: null,
  };
}

/** Farther than anything moves in one sample: it was put there. */
const LEAP = 900;

/** Reads a track between its samples. */
export class Sampler {
  /** First sample of the round of each sample. */
  private readonly rounds: number[];
  readonly goals: Moment[];

  constructor(readonly track: Track) {
    this.rounds = track.cuts;
    this.goals = track.events.filter((event) => event.kind === "goal");
  }

  /** First and last sample of the round being played at `t`. */
  roundAt(t: number): [number, number] {
    let low = 0;
    let high = this.rounds.length;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (this.rounds[middle] <= t) low = middle;
      else high = middle;
    }
    return [this.rounds[low] ?? 0, (this.rounds[low + 1] ?? this.track.samples) - 1];
  }

  /** Where something is, on a curve through the samples around. */
  place([xs, ys, zs]: Path, t: number, out: number[]): number[] {
    const [first, last] = this.roundAt(t);
    const i = Math.min(Math.max(Math.floor(t), first), last);
    const next = Math.min(i + 1, last);
    const along = Math.min(Math.max(t - i, 0), 1);
    const leaps =
      Math.abs(xs[next] - xs[i]) + Math.abs(ys[next] - ys[i]) + Math.abs(zs[next] - zs[i]) > LEAP;
    if (next === i || leaps) {
      out[0] = xs[i];
      out[1] = ys[i];
      out[2] = zs[i];
      return out;
    }
    const before = Math.max(i - 1, first);
    const after = Math.min(next + 1, last);
    out[0] = curve(xs[before], xs[i], xs[next], xs[after], along);
    out[1] = curve(ys[before], ys[i], ys[next], ys[after], along);
    out[2] = curve(zs[before], zs[i], zs[next], zs[after], along);
    return out;
  }

  /** Quaternion of a car, x y z w. */
  turn(path: CarPath["turn"], t: number, out: number[]): number[] {
    const [first, last] = this.roundAt(t);
    const i = Math.min(Math.max(Math.floor(t), first), last);
    const next = Math.min(i + 1, last);
    const along = Math.min(Math.max(t - i, 0), 1);
    let size = 0;
    for (let axis = 0; axis < 4; axis++) {
      const value = path[axis][i] + (path[axis][next] - path[axis][i]) * along;
      out[axis] = value;
      size += value * value;
    }
    size = Math.sqrt(size) || 1;
    for (let axis = 0; axis < 4; axis++) out[axis] /= size;
    return out;
  }

  hasCar(player: number, t: number): boolean {
    return this.track.cars[player].boost[this.index(t)] >= 0;
  }

  /** Units a second, from one sample to the next. */
  speed([xs, ys, zs]: Path, t: number): number {
    const [first, last] = this.roundAt(t);
    const i = Math.min(Math.max(Math.floor(t), first + 1), last);
    const from = Math.max(i - 1, first);
    const moved = Math.hypot(xs[i] - xs[from], ys[i] - ys[from], zs[i] - zs[from]);
    return moved > LEAP ? 0 : moved * this.track.hz;
  }

  index(t: number): number {
    return Math.min(Math.max(Math.floor(t), 0), this.track.samples - 1);
  }

  /** The goal being celebrated: the ball is gone until the next round. */
  celebration(t: number): Moment | null {
    const [first] = this.roundAt(t);
    return this.goals.find((goal) => goal.at >= first && goal.at <= t) ?? null;
  }

  scoreAt(t: number): [number, number] {
    const score: [number, number] = [0, 0];
    for (const goal of this.goals) if (goal.at <= t) score[goal.team]++;
    return score;
  }

  isOvertime(t: number): boolean {
    return this.track.overtime !== null && t >= this.track.overtime;
  }

  /** Who touched the ball last. Only without a replay. */
  lastTouch(t: number): Touch | null {
    const [first] = this.roundAt(t);
    const touches = this.track.touches ?? [];
    let found: Touch | null = null;
    for (const touch of touches) {
      if (touch.at > t) break;
      if (touch.at >= first) found = touch;
    }
    return found;
  }
}

function curve(a: number, b: number, c: number, d: number, t: number): number {
  return (
    b +
    0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
  );
}

/** How far towards a goal the ball was, -1 to 1, in even slices of the match. */
export function pressure(track: Track, slices: number): number[] {
  const along = track.ball[1];
  const raw = Array.from({ length: slices }, (_, slice) => {
    const from = Math.floor((slice / slices) * track.samples);
    const to = Math.max(from + 1, Math.floor(((slice + 1) / slices) * track.samples));
    let sum = 0;
    for (let i = from; i < to; i++) sum += along[i] / 5120;
    return sum / (to - from);
  });
  return raw.map((_, i) => {
    let sum = 0;
    let weight = 0;
    for (let j = Math.max(0, i - 3); j <= Math.min(slices - 1, i + 3); j++) {
      const share = 4 - Math.abs(i - j);
      sum += raw[j] * share;
      weight += share;
    }
    return sum / weight;
  });
}

/** Worth going to: an assist, or the shot of a goal, is the goal itself. */
export function listPlays({ events, hz }: Track): Moment[] {
  return events.filter(
    (event) =>
      event.kind !== "assist" &&
      !(
        event.kind === "shot" &&
        events.some(
          (goal) =>
            goal.kind === "goal" &&
            goal.player === event.player &&
            goal.name === event.name &&
            goal.at >= event.at - hz &&
            goal.at - event.at < 4 * hz,
        )
      ),
  );
}

/** Whether both are the same account, whatever way each source writes it. */
export function isSameAccount(a: string, b: string): boolean {
  const uid = (id: string) => (id.split("|")[1] ?? id).toLowerCase();
  return uid(a) === uid(b);
}
