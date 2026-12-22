import { describe, expect, it } from "vitest";
import { currentSeason, RL_SEASONS, seasonByNumber } from "./seasons";

const day = (date: string) => new Date(`${date}T12:00:00`);

describe("seasons", () => {
  it("puts Season 25 on its real launch day, 14 December 2026", () => {
    expect(currentSeason(day("2026-12-13"))?.number).toBe(24);
    expect(currentSeason(day("2026-12-14"))?.number).toBe(25);
    expect(seasonByNumber(24)?.endDate).toBe("2026-12-13");
  });

  it("never counts a day in two seasons nor leaves one out", () => {
    RL_SEASONS.slice(1).forEach((season, index) => {
      const next = new Date(`${RL_SEASONS[index].endDate}T12:00:00`);
      next.setDate(next.getDate() + 1);
      expect(next.toLocaleDateString("sv-SE")).toBe(season.startDate);
    });
  });

  it("keeps the last season as current after its expected end", () => {
    expect(currentSeason(day("2027-04-30"))?.number).toBe(25);
    expect(currentSeason(day("2019-01-01"))).toBeUndefined();
  });
});
