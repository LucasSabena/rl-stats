import type { MatchDetail, Team } from "@/lib/types";
import type { Moment, MomentKind, Side, Touch, Track } from "./track";

const HZ = 15;
/** Longest wait shown between two touches, in seconds. */
const LONGEST_WAIT = 3;
const CELEBRATION = 1.5;
const BALL_AT_REST = 93;

const FEED: Record<string, MomentKind | undefined> = {
  Shot: "shot",
  Save: "save",
  EpicSave: "epicSave",
  Demolish: "demo",
};

const sideOf = (team: Team): Side => (team === 1 ? 1 : 0);

function findLast<T>(list: T[], fits: (item: T) => boolean): T | undefined {
  for (let i = list.length - 1; i >= 0; i--) if (fits(list[i])) return list[i];
  return undefined;
}

interface Stop {
  /** Tenths of a second since the match started. */
  when: number;
  place: number[];
  clock: number | null;
  touch: Omit<Touch, "at"> | null;
  goal: Omit<Moment, "at"> | null;
}

/**
 * Without a replay nobody knows where the cars were, but every touch on the
 * ball is there: the ball going from one to the next tells the match too.
 * Null when there is not enough to tell.
 */
export function buildLightTrack(match: MatchDetail): Track | null {
  const stops: Stop[] = match.players.flatMap((player) =>
    (player.hits ?? []).flatMap(([x, y, z, , , clock, when]) =>
      when == null
        ? []
        : [
            {
              when,
              place: [x, y, z],
              clock,
              touch: { name: player.name, team: sideOf(player.team) },
              goal: null,
            },
          ],
    ),
  );
  if (stops.length < 5) return null;

  // Both come from the same events, in the same order.
  const goals = [...match.goals];
  const kickoffs: number[] = [];
  for (const event of match.events) {
    if (event.tenths === undefined) return null;
    if (event.type === "RoundStarted") kickoffs.push(event.tenths);
    const goal = event.type === "GoalScored" ? goals.shift() : undefined;
    if (!goal) continue;
    stops.push({
      when: event.tenths,
      // Blue scores where y grows.
      place: goal.location ?? [0, goal.scorerTeam === 0 ? 5215 : -5215, 320],
      clock: null,
      touch: null,
      goal: { kind: "goal", player: null, team: sideOf(goal.scorerTeam), name: goal.scorerName },
    });
  }
  stops.sort((a, b) => a.when - b.when);

  const clock: number[] = [];
  const ball: [number[], number[], number[]] = [[], [], []];
  const cuts: number[] = [];
  const events: Moment[] = [];
  const touches: Touch[] = [];
  let overtime: number | null = null;
  let time = 300;
  const push = (place: number[]) => {
    clock.push(time);
    for (let axis = 0; axis < 3; axis++) ball[axis].push(Math.round(place[axis]));
  };

  /** When each sample a stop ended at happened. */
  const reached: { when: number; at: number }[] = [];
  let previous: Stop | null = null;
  for (const stop of stops) {
    if (!previous) {
      cuts.push(clock.length);
      const kickoff = findLast(kickoffs, (at) => at <= stop.when) ?? stop.when - 20;
      previous = { ...stop, when: kickoff, place: [0, 0, BALL_AT_REST] };
      // A goal can come without a touch, but not a touch in overtime.
      if (stop.touch && stop.clock === null) overtime ??= clock.length;
      push(previous.place);
    }
    const wait = Math.min((stop.when - previous.when) / 10, LONGEST_WAIT);
    const count = Math.max(1, Math.round(wait * HZ));
    // Fast at first and then slower, and falling: how a ball that was hit goes.
    const rise = Math.min(wait * wait * 90, 500);
    for (let step = 1; step <= count; step++) {
      const along = step / count;
      const eased = along + 0.35 * along * (1 - along);
      const place = previous.place.map((from, axis) => from + (stop.place[axis] - from) * eased);
      place[2] += rise * 4 * along * (1 - along);
      if (step === count && stop.clock !== null) time = stop.clock;
      push(place);
    }
    const at = clock.length - 1;
    reached.push({ when: stop.when, at });
    if (stop.touch) touches.push({ at, ...stop.touch });
    previous = stop;
    if (stop.goal) {
      events.push({ at, ...stop.goal });
      for (let i = 0; i < CELEBRATION * HZ; i++) push(stop.place);
      previous = null;
    }
  }

  for (const { type, tenths = 0, data } of match.events) {
    const kind = type === "StatfeedEvent" ? FEED[String(data.event_type).replace(/\s/g, "")] : undefined;
    // The game tells a moment after it happened.
    const last = kind && findLast(reached, ({ when }) => when <= tenths);
    if (!last) continue;
    events.push({
      kind,
      at: last.at,
      player: null,
      team: data.team === 1 ? 1 : 0,
      name: String(data.player_name),
    });
  }
  events.sort((a, b) => a.at - b.at);

  return {
    hz: HZ,
    samples: clock.length,
    cuts,
    overtime,
    players: [],
    events,
    clock,
    ball,
    cars: [],
    touches,
  };
}
