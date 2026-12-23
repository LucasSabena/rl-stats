import { describe, expect, it, vi } from "vitest";
import { generateDetail, generateHistory } from "@/dev/mockData";
import { makeTrack } from "@/dev/mockTrack";
import type { MatchDetail } from "@/lib/types";
import { paintHeat, positionHeat, positioning, territory, touchHeat } from "./heat";
import { buildLightTrack } from "./lightTrack";
import { Playback } from "./playback";
import { isSameAccount, listPlays, parseTrack, pressure, Sampler, type Track } from "./track";

const match = generateHistory(1_780_000_000).find((m) => m.scoreBlue + m.scoreOrange > 2)!;
const recorded = parseTrack(makeTrack(match, generateDetail(match)))!;
const sum = (cells: ArrayLike<number>) => Array.from(cells).reduce((a, b) => a + b, 0);

/** One blue car going forward with the ball still, and a cut half-way. */
function tiny(): Track {
  const along = [-4000, -3500, -3000, 0, 1000, 4000];
  const still = along.map(() => 0);
  return {
    hz: 2, samples: 6, cuts: [0, 3], overtime: null,
    players: [{ id: "a", name: "A", team: 0 }],
    events: [{ kind: "goal", at: 2, player: 0, team: 0 }],
    clock: [300, 299, 299, 298, 298, 297],
    ball: [still, still, still],
    cars: [{
      place: [still, along, still],
      turn: [still, still, still, along.map(() => 256)],
      boost: [33, 33, 0, 100, 100, -1], boosting: still,
    }],
    touches: null,
  };
}

describe("tracks", () => {
  it("reads the bytes of the backend", () => {
    expect(recorded.players).toHaveLength(match.teamSize * 2);
    expect(recorded.ball[0]).toHaveLength(recorded.samples);
    expect(recorded.events.filter(({ kind }) => kind === "goal")).toHaveLength(
      match.scoreBlue + match.scoreOrange,
    );
    expect(parseTrack(new ArrayBuffer(0))).toBeNull();
  });

  it("moves between samples but never across a cut", () => {
    const sampler = new Sampler(tiny());
    const [path] = [sampler.track.cars[0].place];
    expect(sampler.place(path, 0.5, [0, 0, 0])[1]).toBeCloseTo(-3750, -2);
    // The next round starts at 3: until then it waits where the last one ended.
    expect(sampler.place(path, 2.9, [0, 0, 0])[1]).toBe(-3000);
    expect(sampler.place(path, 3, [0, 0, 0])[1]).toBe(0);
    expect(sampler.hasCar(0, 5)).toBe(false);
  });

  it("knows the score and which goal is being celebrated", () => {
    const sampler = new Sampler(tiny());
    expect(sampler.scoreAt(1.9)).toEqual([0, 0]);
    expect(sampler.scoreAt(2)).toEqual([1, 0]);
    expect(sampler.celebration(2.5)?.at).toBe(2);
    expect(sampler.celebration(3)).toBeNull();
  });

  it("matches accounts written by different sources", () => {
    expect(isSameAccount("Steam|76|0", "steam|76")).toBe(true);
    expect(isSameAccount("Steam|76|0", "Steam|77|0")).toBe(false);
  });
});

describe("heat maps", () => {
  it("adds up the seconds of the car, and only while there was one", () => {
    const track = tiny();
    expect(sum(positionHeat(track, 0, "all", "all").cells)).toBeCloseTo(2.5);
    expect(sum(positionHeat(track, 0, "all", "empty").cells)).toBeCloseTo(0.5);
    expect(sum(positionHeat(track, 0, "all", "boost").cells)).toBeCloseTo(2);
  });

  it("tells attack from defense for each team", () => {
    expect(positioning(tiny(), 0)).toEqual({
      defense: 60, middle: 40, attack: 0, behindBall: 60, toBall: 23,
    });
    const orange = tiny();
    orange.players[0].team = 1;
    expect(positioning(orange, 0)).toMatchObject({ defense: 0, attack: 60 });
  });

  it("puts blue's goal on the left and paints the hottest place red", () => {
    const grid = touchHeat([[0, -5000, 93, 0, 50, 300]]);
    const at = Array.from(grid.cells).indexOf(1);
    expect(at % grid.columns).toBeLessThan(2);
    const pixels = paintHeat(grid);
    expect(pixels[at * 4]).toBeGreaterThan(200);
    expect(pixels[at * 4 + 3]).toBeGreaterThan(200);
    expect(sum(paintHeat(touchHeat([])))).toBe(0);
  });

  it("shares the match between both teams", () => {
    const [blue, orange] = territory(recorded);
    expect(blue + orange).toBe(100);
    for (const value of pressure(recorded, 50)) expect(Math.abs(value)).toBeLessThanOrEqual(1);
  });
});

describe("the light version", () => {
  const player = (name: string, team: 0 | 1, hits: unknown) => ({ id: name, name, team, hits });
  const detail = (overrides: object = {}) =>
    ({
      id: 1,
      players: [
        player("A", 0, [[0, 0, 93, 0, 50, 298, 20], [500, 2000, 93, 0, 50, 296, 40], [0, 3000, 93, 0, 50, 290, 100]]),
        player("B", 1, [[0, 2500, 93, 0, 50, 294, 60], [0, -1000, 93, 0, 50, 280, 300]]),
      ],
      goals: [{ id: "g", scorerName: "A", scorerTeam: 0, location: [0, 5120, 200], ballSpeed: 90, time: 11 }],
      events: [
        { id: "1", type: "RoundStarted", time: 0, tenths: 5, data: {} },
        { id: "2", type: "StatfeedEvent", time: 6, tenths: 61, data: { event_type: "EpicSave", player_name: "B", team: 1 } },
        { id: "3", type: "GoalScored", time: 11, tenths: 115, data: {} },
        { id: "4", type: "RoundStarted", time: 20, tenths: 280, data: {} },
      ],
      ...overrides,
    }) as unknown as MatchDetail;

  it("takes the ball from touch to touch and into the goal", () => {
    const track = buildLightTrack(detail())!;
    const sampler = new Sampler(track);
    expect(track.touches?.map(({ name }) => name)).toEqual(["A", "A", "B", "A", "B"]);
    const [goal] = sampler.goals;
    expect(sampler.place(track.ball, goal.at, [0, 0, 0])).toEqual([0, 5120, 200]);
    expect(goal.name).toBe("A");
    // After the goal it starts again from the middle.
    expect(track.cuts).toHaveLength(2);
    expect(sampler.place(track.ball, track.cuts[1], [0, 0, 0])).toEqual([0, 0, 93]);
    expect(track.events.find(({ kind }) => kind === "epicSave")?.at).toBe(track.touches?.[2].at);
  });

  it("is not there for matches of versions that did not keep the order", () => {
    const old = detail();
    for (const { hits } of old.players) hits?.forEach((hit) => hit.splice(6, 1));
    expect(buildLightTrack(old)).toBeNull();
    const events = detail().events.map((event) => ({ ...event, tenths: undefined }));
    expect(buildLightTrack(detail({ events }))).toBeNull();
  });
});

describe("plays", () => {
  it("does not list twice what ended in a goal", () => {
    const track = tiny();
    track.hz = 15;
    track.events = [
      { kind: "shot", at: 10, player: 0, team: 0 },
      { kind: "assist", at: 40, player: 1, team: 0 },
      { kind: "goal", at: 40, player: 0, team: 0 },
      { kind: "shot", at: 400, player: 0, team: 0 },
    ];
    expect(listPlays(track).map(({ at }) => at)).toEqual([40, 400]);
  });
});

describe("Playback", () => {
  it("draws only when something changes and stops at the end", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
    vi.stubGlobal("cancelAnimationFrame", () => frames.splice(0));
    const step = (now: number) => frames.splice(0).forEach((f) => f(now));
    const view = { draw: vi.fn(() => false), resize: vi.fn(), select: vi.fn(), dispose: vi.fn() };
    const end = vi.fn();
    const playback = new Playback(10, 15, { frame: vi.fn(), end });

    playback.show(view);
    step(0);
    expect(view.draw).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(0);

    playback.speed = 4;
    playback.setPlaying(true);
    for (let now = 0; frames.length && now < 5000; now += 50) step(now);
    expect(playback.time).toBe(9);
    expect(end).toHaveBeenCalledOnce();

    // Out of sight nothing is drawn, and playing again starts over.
    playback.setVisible(false);
    playback.setPlaying(true);
    expect(frames).toHaveLength(0);
    expect(playback.time).toBe(0);
    vi.unstubAllGlobals();
  });
});
