// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { CarsPanel } from "./CarsPanel";
import type { BreakdownBucket, BreakdownData } from "@/lib/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "es" } }),
}));

const state: { data?: BreakdownData } = {};
vi.mock("@/hooks/useAnalytics", () => ({
  useCustomBreakdown: () => ({ data: state.data, isLoading: false }),
}));

afterEach(cleanup);

const bucket = (car: string, overrides: Partial<BreakdownBucket>): BreakdownBucket => ({
  key: car, label: car, played: 10, won: 7, lost: 3, winRate: 70,
  avgGoals: 1.2, avgAssists: 0, avgSaves: 0, avgShots: 0, avgDemos: 0, avgScore: 0,
  avgSpeed: null, boostPerMinute: null, emptyPct: null, airPct: null,
  ...overrides,
});

const props = {
  period: "month" as const,
  playlist: "all" as const,
  matchType: "all" as const,
  scope: "me" as const,
  playerId: null,
  username: "Yo",
  dateLabel: "Mes",
};

describe("CarsPanel", () => {
  it("compares the cars by result and by driving", () => {
    state.data = {
      available: true,
      minSample: 3,
      buckets: [
        bucket("body_octane", { avgSpeed: 53.4, boostPerMinute: 338.2, emptyPct: 12.4, airPct: 21.5 }),
        bucket("body_grain", { played: 2, winRate: 0 }),
      ],
    };
    render(<CarsPanel {...props} />);
    const cells = (car: string) =>
      within(screen.getByText(car).closest("tr") as HTMLElement)
        .getAllByRole("cell")
        .map((cell) => cell.textContent);
    expect(cells("Octane")).toEqual(["10", "70%", "1,2", "53\u00a0km/h", "338", "12%", "22%"]);
    // Nothing measured is not the same as zero.
    expect(cells("Fennec").slice(3)).toEqual(["—", "—", "—", "—"]);
  });

  it("is not there until some match recorded its car", () => {
    state.data = { available: true, minSample: 3, buckets: [] };
    expect(render(<CarsPanel {...props} />).container.textContent).toBe("");
  });
});
