import {
  BIG_PADS,
  CENTER_CIRCLE,
  GOAL_DEPTH,
  GOAL_HALF_WIDTH,
  HALF_LENGTH,
  HALF_WIDTH,
  OUTLINE,
  SMALL_PADS,
  VIEW,
} from "@/lib/pitch";
import type { Moment, Sampler } from "./track";

/** What draws the match on a canvas, one moment at a time. */
export interface MatchView {
  resize(width: number, height: number, ratio: number): void;
  /**
   * `elapsed` is the real time since the last frame, in seconds. True while it
   * needs more frames to settle, even if the match is paused.
   */
  draw(t: number, elapsed: number): boolean;
  select(player: number | null): void;
  dispose(): void;
}

/** Bigger than life: at this scale a real car is a few pixels. */
const CAR = { length: 270, width: 165 };
const BALL = 125;
const SUPERSONIC = 2200;
const BALL_TAIL = 14;
const FLAME = 7;
/** Seconds the name of a play stays over who made it. */
const TAG_SECONDS = 1.8;

interface Colors {
  team: [string, string];
  floor: string;
  stripe: string;
  line: string;
  pad: string;
  bigPad: string;
  text: string;
  halo: string;
  ball: string;
  boost: string;
  empty: string;
}

function readColors(): Colors {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => style.getPropertyValue(name).trim();
  const dark = document.documentElement.classList.contains("dark");
  return {
    team: [color("--team-blue"), color("--team-orange")],
    floor: dark ? "#141b1f" : "#e9efec",
    stripe: dark ? "#172026" : "#e2eae6",
    line: dark ? "rgb(255 255 255 / 0.2)" : "rgb(20 40 40 / 0.22)",
    pad: dark ? "rgb(255 255 255 / 0.09)" : "rgb(20 40 40 / 0.1)",
    bigPad: dark ? "rgb(251 191 36 / 0.28)" : "rgb(217 119 6 / 0.3)",
    text: dark ? "#f5f7fa" : "#1b2430",
    halo: dark ? "rgb(8 12 16 / 0.85)" : "rgb(255 255 255 / 0.9)",
    ball: dark ? "#f8fafc" : "#ffffff",
    boost: color("--boost-mid"),
    empty: dark ? "rgb(255 255 255 / 0.16)" : "rgb(20 40 40 / 0.18)",
  };
}

const place = [0, 0, 0];
const turn = [0, 0, 0, 1];

export class View2D implements MatchView {
  private readonly context: CanvasRenderingContext2D;
  private readonly pitch = document.createElement("canvas");
  private readonly colors = readColors();
  private selected: number | null = null;
  private width = 1;
  private height = 1;
  /** Pixels per game unit. */
  private scale = 1;
  private readonly font = getComputedStyle(document.body).fontFamily;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly sampler: Sampler,
    private readonly tagOf: (moment: Moment) => string | null,
  ) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2D canvas");
    this.context = context;
  }

  resize(width: number, height: number, ratio: number) {
    this.width = Math.max(1, Math.round(width * ratio));
    this.height = Math.max(1, Math.round(height * ratio));
    for (const canvas of [this.canvas, this.pitch]) {
      canvas.width = this.width;
      canvas.height = this.height;
    }
    this.scale = Math.min(this.width / VIEW.width, this.height / VIEW.height);
    const context = this.pitch.getContext("2d");
    if (!context) return;
    this.toField(context);
    drawPitch(context, this.colors, 1 / this.scale);
  }

  select(player: number | null) {
    this.selected = player;
  }

  dispose() {
    // Gives the memory back without waiting for the collector.
    this.canvas.width = this.pitch.width = 0;
  }

  private toField(context: CanvasRenderingContext2D) {
    context.setTransform(this.scale, 0, 0, this.scale, this.width / 2, this.height / 2);
  }

  draw(t: number): boolean {
    const { context: c, sampler } = this;
    const { track } = sampler;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.width, this.height);
    c.drawImage(this.pitch, 0, 0);
    this.toField(c);

    const goal = sampler.celebration(t);
    if (goal) this.drawGoal(goal, t);

    const [first] = sampler.roundAt(t);
    const present: number[] = [];
    track.cars.forEach((_, player) => {
      if (sampler.hasCar(player, t)) present.push(player);
    });
    for (const player of present) this.drawFlame(player, t, first);
    // Who is higher goes on top.
    const height = (player: number) => track.cars[player].place[2][sampler.index(t)];
    present.sort((a, b) => height(a) - height(b));
    for (const player of present) this.drawCar(player, t);
    if (!goal) this.drawBall(t, first);
    for (const player of present) this.drawName(player, t);
    if (track.touches) this.drawToucher(t);
    this.drawTags(t);
    return false;
  }

  private drawGoal(goal: Moment, t: number) {
    const { context: c, sampler, colors } = this;
    const since = (t - goal.at) / sampler.track.hz;
    sampler.place(sampler.track.ball, goal.at, place);
    c.strokeStyle = colors.team[goal.team];
    for (const delay of [0, 0.18, 0.36]) {
      const age = (since - delay) / 1.1;
      if (age <= 0 || age >= 1) continue;
      c.globalAlpha = 1 - age;
      c.lineWidth = 110 * (1 - age) + 10;
      c.beginPath();
      c.arc(place[1], -place[0], 200 + 1900 * (1 - (1 - age) ** 3), 0, Math.PI * 2);
      c.stroke();
    }
    c.globalAlpha = 1;
  }

  /** Where it was, thinner and fainter the longer ago. */
  private drawTail(
    path: Parameters<Sampler["place"]>[0],
    t: number,
    from: number,
    width: number,
    color: string,
    strength: number,
    isOn?: (sample: number) => boolean,
  ) {
    const { context: c, sampler } = this;
    const steps = Math.max(1, Math.round((t - from) * 2));
    c.strokeStyle = color;
    c.lineCap = "round";
    sampler.place(path, from, place);
    let [x, y] = [place[1], -place[0]];
    for (let step = 1; step <= steps; step++) {
      const along = step / steps;
      const at = from + (t - from) * along;
      sampler.place(path, at, place);
      const [nextX, nextY] = [place[1], -place[0]];
      if ((!isOn || isOn(sampler.index(at))) && Math.hypot(nextX - x, nextY - y) < 700) {
        c.globalAlpha = strength * along * along;
        c.lineWidth = width * (0.25 + 0.75 * along);
        c.beginPath();
        c.moveTo(x, y);
        c.lineTo(nextX, nextY);
        c.stroke();
      }
      [x, y] = [nextX, nextY];
    }
    c.globalAlpha = 1;
  }

  private drawFlame(player: number, t: number, first: number) {
    const { sampler, colors } = this;
    const car = sampler.track.cars[player];
    const from = Math.max(first, t - FLAME);
    this.drawTail(car.place, t, from, 110, colors.boost, 0.75, (at) => car.boosting[at] > 0);
    if (sampler.speed(car.place, t) >= SUPERSONIC) {
      this.drawTail(car.place, t, from, 60, colors.text, 0.45);
    }
  }

  private drawCar(player: number, t: number) {
    const { context: c, sampler, colors } = this;
    const { track } = sampler;
    const car = track.cars[player];
    sampler.place(car.place, t, place);
    const [x, y, z] = [place[1], -place[0], place[2]];
    const [qx, qy, qz, qw] = sampler.turn(car.turn, t, turn);
    // Where the nose points, seen from above: along is y, up is x.
    const ahead = 1 - 2 * (qy * qy + qz * qz);
    const side = 2 * (qx * qy + qw * qz);
    const angle = Math.atan2(-ahead, side);
    const foreshort = Math.max(0.55, Math.hypot(ahead, side));
    const grow = 1 + (z / 2044) * 0.55;
    const color = colors.team[track.players[player].team];

    // The shadow stays on the floor: the farther, the higher the car.
    c.save();
    c.translate(x + z * 0.1, y + z * 0.16);
    c.rotate(angle);
    c.globalAlpha = 0.28;
    c.fillStyle = "#000";
    body(c, CAR.length * foreshort, CAR.width);
    c.fill();
    c.restore();

    c.save();
    c.translate(x, y);
    c.scale(grow, grow);
    if (player === this.selected) {
      c.beginPath();
      c.arc(0, 0, 330, 0, Math.PI * 2);
      c.fillStyle = color;
      c.globalAlpha = 0.18;
      c.fill();
      c.globalAlpha = 1;
    }
    const boost = car.boost[sampler.index(t)] / 100;
    c.lineCap = "butt";
    c.lineWidth = 34;
    c.strokeStyle = colors.empty;
    c.beginPath();
    c.arc(0, 0, 225, 0, Math.PI * 2);
    c.stroke();
    if (boost > 0) {
      c.strokeStyle = colors.boost;
      c.beginPath();
      c.arc(0, 0, 225, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * boost);
      c.stroke();
    }

    c.rotate(angle);
    c.fillStyle = color;
    c.strokeStyle = colors.halo;
    c.lineWidth = 22;
    body(c, CAR.length * foreshort, CAR.width);
    c.stroke();
    c.fill();
    c.fillStyle = "rgb(10 14 20 / 0.72)";
    c.beginPath();
    c.roundRect(-CAR.length * 0.2 * foreshort, -CAR.width * 0.34, CAR.length * 0.36 * foreshort, CAR.width * 0.68, 28);
    c.fill();
    c.restore();
  }

  private drawName(player: number, t: number) {
    const { sampler } = this;
    const { name } = sampler.track.players[player];
    sampler.place(sampler.track.cars[player].place, t, place);
    const isSelected = player === this.selected;
    this.write(name, place[1], -place[0] + 250 + place[2] * 0.07, isSelected ? 13 : 11, isSelected ? 700 : 500);
  }

  private drawBall(t: number, first: number) {
    const { context: c, sampler, colors } = this;
    const { track } = sampler;
    const touch = track.touches ? sampler.lastTouch(t) : null;
    const tail = touch ? colors.team[touch.team] : colors.text;
    this.drawTail(track.ball, t, Math.max(first, t - BALL_TAIL), BALL * 1.1, tail, touch ? 0.8 : 0.45);
    sampler.place(track.ball, t, place);
    const [x, y, z] = [place[1], -place[0], place[2]];
    const grow = 1 + (z / 2044) * 0.9;
    c.fillStyle = "#000";
    c.globalAlpha = 0.3;
    c.beginPath();
    c.arc(x + z * 0.1, y + z * 0.16, BALL, 0, Math.PI * 2);
    c.fill();
    c.globalAlpha = 1;
    c.fillStyle = colors.ball;
    c.strokeStyle = "rgb(15 20 28 / 0.9)";
    c.lineWidth = 26;
    c.beginPath();
    c.arc(x, y, BALL * grow, 0, Math.PI * 2);
    c.fill();
    c.stroke();
  }

  private drawToucher(t: number) {
    const { sampler } = this;
    const touch = sampler.lastTouch(t);
    if (!touch || sampler.celebration(t)) return;
    // Next to where it was hit, not running after the ball.
    sampler.place(sampler.track.ball, touch.at, place);
    const age = (t - touch.at) / sampler.track.hz;
    const { context: c, colors } = this;
    c.globalAlpha = Math.max(0, 1 - age / 1.4);
    c.strokeStyle = colors.team[touch.team];
    c.lineWidth = 30;
    c.beginPath();
    c.arc(place[1], -place[0], 170 + 260 * Math.min(1, age * 2), 0, Math.PI * 2);
    c.stroke();
    this.write(touch.name, place[1], -place[0] + 330, 12, 600);
    c.globalAlpha = 1;
  }

  private drawTags(t: number) {
    const { context: c, sampler, colors } = this;
    const { track } = sampler;
    const lift = new Map<number, number>();
    for (const moment of track.events) {
      const age = (t - moment.at) / track.hz;
      if (age < 0) break;
      if (age > TAG_SECONDS || moment.player === null || !sampler.hasCar(moment.player, t)) continue;
      const text = this.tagOf(moment);
      if (!text) continue;
      const above = lift.get(moment.player) ?? 0;
      lift.set(moment.player, above + 1);
      sampler.place(track.cars[moment.player].place, t, place);
      const size = this.pixels(11);
      c.font = `700 ${size}px ${this.font}`;
      const width = c.measureText(text).width + size * 1.2;
      const x = place[1];
      const y = -place[0] - 400 - above * size * 1.9 - Math.min(1, age * 5) * 60;
      c.globalAlpha = Math.min(1, age * 8, (TAG_SECONDS - age) * 3);
      c.fillStyle = colors.team[moment.team];
      c.beginPath();
      c.roundRect(x - width / 2, y - size * 0.85, width, size * 1.7, size * 0.85);
      c.fill();
      c.fillStyle = "#0b0f14";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(text, x, y + size * 0.06);
      c.globalAlpha = 1;
    }
  }

  /** Game units that take up that many pixels on screen, on big canvases more. */
  private pixels(size: number): number {
    const ratio = this.canvas.clientWidth ? this.width / this.canvas.clientWidth : 1;
    const grow = Math.min(1.5, Math.max(0.85, this.width / ratio / 820));
    return (size * ratio * grow) / this.scale;
  }

  private write(text: string, x: number, y: number, size: number, weight: number) {
    const { context: c, colors } = this;
    const pixels = this.pixels(size);
    c.font = `${weight} ${pixels}px ${this.font}`;
    c.textAlign = "center";
    c.textBaseline = "top";
    c.lineJoin = "round";
    c.lineWidth = pixels * 0.28;
    c.strokeStyle = colors.halo;
    c.strokeText(text, x, y);
    c.fillStyle = colors.text;
    c.fillText(text, x, y);
  }
}

/** A car from above, pointing right. */
function body(c: CanvasRenderingContext2D, length: number, width: number) {
  c.beginPath();
  c.roundRect(-length / 2, -width / 2, length, width, [width * 0.22, width * 0.46, width * 0.46, width * 0.22]);
}

function outline(c: CanvasRenderingContext2D) {
  c.beginPath();
  for (const [x, y] of OUTLINE) c.lineTo(x, y);
  c.closePath();
}

type PitchColors = Pick<Colors, "team" | "floor" | "stripe" | "line" | "pad" | "bigPad">;

/** Over a context that measures in game units. */
export function drawPitch(c: CanvasRenderingContext2D, colors: PitchColors, pixel: number) {
  c.lineWidth = 1.5 * pixel;
  for (const side of [-1, 1]) {
    c.fillStyle = c.strokeStyle = colors.team[side === -1 ? 0 : 1];
    const x = side === -1 ? -HALF_LENGTH - GOAL_DEPTH : HALF_LENGTH;
    c.globalAlpha = 0.16;
    c.fillRect(x, -GOAL_HALF_WIDTH, GOAL_DEPTH, GOAL_HALF_WIDTH * 2);
    c.globalAlpha = 1;
    c.strokeRect(x, -GOAL_HALF_WIDTH, GOAL_DEPTH, GOAL_HALF_WIDTH * 2);
  }

  c.save();
  outline(c);
  c.fillStyle = colors.floor;
  c.fill();
  c.clip();
  c.fillStyle = colors.stripe;
  const band = (HALF_LENGTH * 2) / 12;
  for (let i = 0; i < 12; i += 2) c.fillRect(-HALF_LENGTH + i * band, -HALF_WIDTH, band, HALF_WIDTH * 2);
  for (const side of [0, 1]) {
    const x = side === 0 ? -HALF_LENGTH : HALF_LENGTH;
    const glow = c.createRadialGradient(x, 0, 0, x, 0, 3400);
    glow.addColorStop(0, colors.team[side]);
    // Plain "transparent" is black, and would leave a grey stain on the way.
    glow.addColorStop(1, `color-mix(in srgb, ${colors.team[side]} 1%, transparent)`);
    c.globalAlpha = 0.16;
    c.fillStyle = glow;
    c.fillRect(-HALF_LENGTH, -HALF_WIDTH, HALF_LENGTH * 2, HALF_WIDTH * 2);
  }
  c.globalAlpha = 1;
  c.restore();

  c.strokeStyle = colors.line;
  outline(c);
  c.moveTo(0, -HALF_WIDTH);
  c.lineTo(0, HALF_WIDTH);
  c.moveTo(CENTER_CIRCLE, 0);
  c.arc(0, 0, CENTER_CIRCLE, 0, Math.PI * 2);
  c.stroke();
  for (const [pads, radius, color] of [
    [SMALL_PADS, 58, colors.pad],
    [BIG_PADS, 130, colors.bigPad],
  ] as const) {
    c.fillStyle = color;
    c.beginPath();
    for (const [x, y] of pads) {
      c.moveTo(x + radius, y);
      c.arc(x, y, radius, 0, Math.PI * 2);
    }
    c.fill();
  }
}
