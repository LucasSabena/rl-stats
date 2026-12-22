import { describe, expect, it } from "vitest";
import { ballsFor } from "./stage/balls";
import { ringsOf, ringTime, winsAt } from "./timing";

describe("choreography", () => {
  it.each([1, 3, 22, 23, 57])("ends the count of a streak of %i on the last ring", (streak) => {
    const last = ringTime(ringsOf(streak) - 1, streak);
    expect(winsAt(0, streak)).toBe(0);
    expect(winsAt(last + 0.001, streak)).toBe(streak);
    for (let time = 0; time < last; time += 0.05) {
      expect(winsAt(time + 0.05, streak)).toBeGreaterThanOrEqual(winsAt(time, streak));
    }
  });

  it.each([1, 90, 240, 241, 5000])("shows every one of %i goals without melting the PC", (goals) => {
    const { balls, each } = ballsFor(goals);
    expect(balls).toBeLessThanOrEqual(240);
    expect(balls * each).toBeGreaterThanOrEqual(goals);
    expect((balls - 1) * each).toBeLessThan(goals);
  });
});
