import { describe, expect, it } from "vitest";
import { Pace } from "./pace";

/** Runs `seconds` of frames; `cost` says how long one takes at a sharpness. */
function run(pace: Pace, seconds: number, cost: (ratio: number) => number) {
  for (let time = 0; time < seconds; ) {
    const elapsed = cost(pace.ratio);
    pace.frame(elapsed);
    time += elapsed;
  }
  return pace.ratio;
}

describe("Pace", () => {
  it("stays sharp when only the opening of a scene is slow", () => {
    const pace = new Pace();
    run(pace, 0.7, () => 0.1);
    expect(run(pace, 10, () => 1 / 60)).toBe(1.5);
  });

  it("gives up pixels until a slow graphics card keeps up", () => {
    const pace = new Pace();
    expect(run(pace, 12, (ratio) => Math.max(1 / 60, ratio ** 2 * 0.035))).toBe(0.75);
  });

  it("goes back to sharp when fewer pixels do not help", () => {
    const pace = new Pace();
    expect(run(pace, 12, () => 1 / 25)).toBe(1.5);
    // A step on trial is not carried into the next scene.
    pace.restart();
    run(pace, 2, () => 1 / 25);
    expect(pace.ratio).toBe(1);
    pace.restart();
    expect(pace.ratio).toBe(1.5);
  });

  it("ignores the time the window was hidden", () => {
    const pace = new Pace();
    for (let i = 0; i < 20; i++) expect(pace.frame(3)).toBe(false);
    expect(pace.ratio).toBe(1.5);
  });
});
