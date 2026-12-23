import { describe, expect, it } from "vitest";
import { mapPlayerStats, type RawMatchPlayer, type RawPlayerStats } from "./core";

function rawPlayer(stats: Partial<RawPlayerStats>): RawMatchPlayer {
  return {
    id: 1,
    primary_id: "Steam|1|0",
    name: "Yo",
    team_num: 0,
    stats: {
      score: 300, goals: 1, shots: 2, assists: 0, saves: 1, touches: 20, demos: 0,
      speed: 81.4, boost: 42,
      ...stats,
    },
  };
}

describe("mapPlayerStats", () => {
  it("keeps what was measured", () => {
    const telemetry = {
      seconds: 300, avgSpeed: 52, distance: 4300, supersonicSeconds: 30, airSeconds: 60,
      boostUsed: 1500, boostCollected: 1600, emptySeconds: 40, fullSeconds: 20,
    };
    const player = mapPlayerStats(
      rawPlayer({ car: "body_grain", telemetry, hits: [[0, 100, 93, 20, 88, 120]] }),
    );
    expect(player).toMatchObject({ car: "body_grain", speed: 81.4, boostAmount: 42, telemetry });
    expect(player.hits).toEqual([[0, 100, 93, 20, 88, 120]]);
  });

  it("does not pass off an unmeasured car as a parked one", () => {
    // Rivals are stored as 0, and older matches as their last reading.
    for (const old of [{ speed: 0, boost: 0 }, { speed: 61, boost: 12 }]) {
      const player = mapPlayerStats(rawPlayer(old));
      expect(player).toMatchObject({ car: null, speed: null, boostAmount: null, telemetry: null });
      expect(player.hits).toEqual([]);
    }
  });
});
