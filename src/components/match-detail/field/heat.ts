import { HALF_LENGTH } from "@/lib/pitch";
import type { BallHit } from "@/lib/types";
import type { Track } from "./track";

export interface HeatGrid {
  columns: number;
  rows: number;
  /** Row by row from the top left, any unit. */
  cells: ArrayLike<number>;
}

export type Phase = "all" | "attack" | "defense";
export type Tank = "all" | "boost" | "empty";

const COLUMNS = 52;
const ROWS = 42;
/** The grid of the backend covers the same, a bit over the pitch. */
export const HEAT_LENGTH = 5200;
export const HEAT_WIDTH = 4200;
/** Less than a small pad: nothing to go anywhere with. */
const EMPTY_TANK = 12;

function cellOf(along: number, across: number): number {
  const column = Math.floor(((along + HEAT_LENGTH) / (2 * HEAT_LENGTH)) * COLUMNS);
  const row = Math.floor(((across + HEAT_WIDTH) / (2 * HEAT_WIDTH)) * ROWS);
  return (
    Math.min(Math.max(row, 0), ROWS - 1) * COLUMNS + Math.min(Math.max(column, 0), COLUMNS - 1)
  );
}

/** Where a player spent the match. Attacking is having the ball past half-way. */
export function positionHeat(track: Track, player: number, phase: Phase, tank: Tank): HeatGrid {
  const cells = new Float32Array(COLUMNS * ROWS);
  const { place, boost } = track.cars[player];
  const forward = track.players[player].team === 0 ? 1 : -1;
  for (let i = 0; i < track.samples; i++) {
    if (boost[i] < 0) continue;
    if (tank !== "all" && boost[i] >= EMPTY_TANK !== (tank === "boost")) continue;
    if (phase !== "all" && track.ball[1][i] * forward > 0 !== (phase === "attack")) continue;
    cells[cellOf(place[1][i], -place[0][i])] += 1 / track.hz;
  }
  return { columns: COLUMNS, rows: ROWS, cells };
}

export function touchHeat(hits: BallHit[]): HeatGrid {
  const cells = new Float32Array(COLUMNS * ROWS);
  for (const [x, y] of hits) cells[cellOf(y, -x)] += 1;
  return { columns: COLUMNS, rows: ROWS, cells };
}

export interface Positioning {
  /** Shares of the time in each third of the pitch, 0-100. */
  defense: number;
  middle: number;
  attack: number;
  /** Share of the time between the ball and the own goal, 0-100. */
  behindBall: number;
  /** Metres. */
  toBall: number;
}

export function positioning(track: Track, player: number): Positioning | null {
  const { place, boost } = track.cars[player];
  const forward = track.players[player].team === 0 ? 1 : -1;
  let [count, defense, attack, behind, distance] = [0, 0, 0, 0, 0];
  for (let i = 0; i < track.samples; i++) {
    if (boost[i] < 0) continue;
    count++;
    const along = place[1][i] * forward;
    if (along < -HALF_LENGTH / 3) defense++;
    else if (along > HALF_LENGTH / 3) attack++;
    if (along < track.ball[1][i] * forward) behind++;
    distance += Math.hypot(
      place[0][i] - track.ball[0][i],
      place[1][i] - track.ball[1][i],
      place[2][i] - track.ball[2][i],
    );
  }
  if (count === 0) return null;
  const share = (part: number) => Math.round((part / count) * 100);
  return {
    defense: share(defense),
    middle: 100 - share(defense) - share(attack),
    attack: share(attack),
    behindBall: share(behind),
    toBall: distance / count / 100,
  };
}

/** Share of the match the ball spent past half-way of each team, 0-100. */
export function territory(track: Track): [number, number] {
  let orangeHalf = 0;
  for (let i = 0; i < track.samples; i++) if (track.ball[1][i] > 0) orangeHalf++;
  const blue = Math.round((orangeHalf / Math.max(1, track.samples)) * 100);
  return [blue, 100 - blue];
}

/** From a little to a lot, over any background: `[at, red, green, blue, alpha]`. */
const RAMP: [number, number, number, number, number][] = [
  [0, 70, 60, 200, 0],
  [0.08, 80, 70, 220, 0.28],
  [0.3, 60, 150, 235, 0.55],
  [0.5, 50, 205, 160, 0.7],
  [0.7, 245, 210, 70, 0.82],
  [0.88, 250, 130, 50, 0.9],
  [1, 235, 60, 50, 0.95],
];
export const RAMP_CSS = `linear-gradient(90deg, ${RAMP.slice(1)
  .map(([at, r, g, b, a]) => `rgb(${r} ${g} ${b} / ${a}) ${Math.round(at * 100)}%`)
  .join(", ")})`;

/** Spreads the cells and turns them into colors, four bytes each. */
export function paintHeat({ columns, rows, cells }: HeatGrid): Uint8ClampedArray<ArrayBuffer> {
  const spread = blur(blur(Float32Array.from(cells), columns, rows, 1), columns, rows, columns);
  // The hottest corner, usually the kickoff spot, must not hide the rest.
  const sorted = spread.filter((value) => value > 0).sort();
  const top = sorted[Math.floor(sorted.length * 0.985)] ?? 0;
  const pixels = new Uint8ClampedArray(columns * rows * 4);
  if (top === 0) return pixels;
  spread.forEach((value, index) => {
    const heat = Math.min(1, (value / top) ** 0.75);
    const step = Math.max(1, RAMP.findIndex(([at]) => at >= heat));
    const [from, to] = [RAMP[step - 1], RAMP[step]];
    const along = (heat - from[0]) / (to[0] - from[0]);
    for (let part = 0; part < 4; part++) {
      const value = from[part + 1] + (to[part + 1] - from[part + 1]) * along;
      pixels[index * 4 + part] = part === 3 ? value * 255 : value;
    }
  });
  return pixels;
}

/** A bell, which stays round when both axes go through it. */
const KERNEL = Array.from({ length: 11 }, (_, i) => Math.exp(-((i - 5) ** 2) / (2 * 1.7 ** 2)) / 4.25);

/** Along one axis: neighbours are `stride` cells apart. */
function blur(from: Float32Array, columns: number, rows: number, stride: number): Float32Array {
  const to = new Float32Array(from.length);
  const reach = (KERNEL.length - 1) / 2;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const at = stride === 1 ? column : row;
      const last = (stride === 1 ? columns : rows) - 1;
      const index = row * columns + column;
      for (let k = -reach; k <= reach; k++) {
        const near = Math.min(Math.max(at + k, 0), last);
        to[index] += from[index + (near - at) * stride] * KERNEL[k + reach];
      }
    }
  }
  return to;
}

