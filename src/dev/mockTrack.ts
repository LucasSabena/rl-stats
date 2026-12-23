import type { PositionHeat } from "@/lib/api";
import type { Moment } from "@/components/match-detail/field/track";
import type { generateDetail, MockMatch } from "./mockData";

const HZ = 15;
const CELEBRATION = 2 * HZ;

/**
 * A made-up match as `get_match_track` sends it: the ball wanders until each
 * goal and the cars go after it.
 */
export function makeTrack(match: MockMatch, detail: ReturnType<typeof generateDetail>): ArrayBuffer {
  const players = detail.players.map(({ primary_id: id, name, team_num: team }) => ({ id, name, team }));
  const cuts = [0];
  const events: Moment[] = [];
  const rows: number[][] = [];
  const cars = players.map((_, i) => ({ x: i * 500 - 1200, y: 0, angle: 0, boost: 33 }));

  const play = (seconds: number, goal: (typeof detail.goals)[number] | null) => {
    const samples = Math.max(HZ * 4, Math.round(seconds * HZ));
    const target = goal?.location ?? [0, 0, 93];
    cars.forEach((car, i) => {
      const side = players[i].team === 0 ? -1 : 1;
      Object.assign(car, { x: ((i % 3) - 1) * 1700, y: side * 3400, angle: 0, boost: 33 });
    });
    for (let i = 0; i < samples + (goal ? CELEBRATION : 0); i++) {
      const t = i / HZ + cuts.length * 9;
      const near = Math.min(1, i / HZ / 2) * Math.min(1, Math.max(0, samples - i) / HZ / 1.5);
      const ball = [
        Math.sin(t * 0.53) * 2900 * near + target[0] * (1 - near) * (i / samples),
        Math.sin(t * 0.31 + 1) * 3900 * near + target[1] * (1 - near) * Math.round(i / samples),
        93 + (Math.abs(Math.sin(t * 1.1)) * 900 + (target[2] - 93)) * near,
      ];
      const row = [Math.max(0, 300 - Math.floor(rows.length / HZ)), ...ball];
      cars.forEach((car, index) => {
        const lag = 500 + index * 420;
        const side = players[index].team === 0 ? -1 : 1;
        const [dx, dy] = [ball[0] - car.x + Math.sin(index * 9) * lag, ball[1] + side * lag - car.y];
        const far = Math.hypot(dx, dy) || 1;
        const step = Math.min(far * 0.06, 120);
        car.x = Math.max(-3900, Math.min(3900, car.x + (dx / far) * step));
        car.y = Math.max(-4950, Math.min(4950, car.y + (dy / far) * step));
        if (step > 5) car.angle = Math.atan2(dy, dx);
        const isBoosting = step > 100 && car.boost > 2;
        car.boost = Math.max(0, Math.min(100, car.boost + (isBoosting ? -2.2 : 0.7)));
        row.push(car.x, car.y, 17, 0, 0, Math.sin(car.angle / 2) * 256, Math.cos(car.angle / 2) * 256);
        row.push(car.boost, isBoosting ? 1 : 0);
      });
      if (goal && i === samples) {
        const player = players.findIndex(({ id }) => id === goal.scorerId);
        events.push({ kind: "goal", at: rows.length, player, team: goal.scorerTeam === 1 ? 1 : 0 });
      }
      rows.push(row);
    }
  };
  const length = match.durationSeconds / (detail.goals.length + 1);
  for (const goal of detail.goals) {
    play(length, goal);
    cuts.push(rows.length);
  }
  play(length, null);

  detail.players.forEach(({ stats, team_num }, player) => {
    for (let i = 0; i < stats.saves; i++) {
      const at = Math.floor(((i + 0.3 + player * 0.09) / (stats.saves + 1)) * rows.length);
      events.push({ kind: "save", at, player, team: team_num === 1 ? 1 : 0 });
    }
  });
  events.sort((a, b) => a.at - b.at);

  let header = JSON.stringify({ hz: HZ, samples: rows.length, cuts, overtime: null, players, events });
  const encode = (text: string) => new TextEncoder().encode(text);
  // The numbers after it have to start at an even byte.
  if (encode(header).length % 2) header += " ";
  const head = encode(header);
  const channels = rows[0].length;
  const data = new ArrayBuffer(4 + head.length + channels * rows.length * 2);
  new DataView(data).setUint32(0, head.length, true);
  new Uint8Array(data, 4).set(head);
  const numbers = new Int16Array(data, 4 + head.length);
  rows.forEach((row, i) => row.forEach((value, channel) => (numbers[channel * rows.length + i] = value)));
  return data;
}

export function makePositionHeat(): PositionHeat {
  const [columns, rows] = [52, 42];
  const blob = (x: number, y: number, size: number, strength: number, column: number, row: number) =>
    strength * Math.exp(-((column - x) ** 2 + (row - y) ** 2) / size);
  const seconds = Array.from({ length: columns * rows }, (_, index) => {
    const [column, row] = [index % columns, Math.floor(index / columns)];
    return (
      blob(9, 21, 40, 9, column, row) +
      blob(24, 11, 60, 6, column, row) +
      blob(29, 30, 90, 5, column, row) +
      blob(42, 17, 45, 4, column, row) +
      1.2
    );
  });
  return { matches: 24, columns, rows, seconds };
}
