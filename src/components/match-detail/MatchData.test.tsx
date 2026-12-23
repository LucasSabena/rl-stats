// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DrivingTable } from "./DrivingTable";
import { FieldMap } from "./FieldMap";
import type { Goal, PlayerStats } from "@/lib/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

function player(overrides: Partial<PlayerStats>): PlayerStats {
  return {
    id: "me", name: "Yo", team: 0,
    score: 300, goals: 1, shots: 2, assists: 0, saves: 1, demos: 0, touches: 20,
    boostAmount: null, speed: null,
    ...overrides,
  };
}

const me = player({
  car: "body_grain",
  speed: 81.4,
  boostAmount: 42,
  telemetry: {
    seconds: 300, avgSpeed: 52, distance: 4333, supersonicSeconds: 30, airSeconds: 75,
    boostUsed: 1500, boostCollected: 1611, emptySeconds: 45, fullSeconds: 15,
  },
  // Attacking from the left: two of three past the half-way line.
  hits: [
    [0, 3000, 93, 20, 100, 200],
    [500, 1000, 1300, 40, 60, 150],
    [-500, -2000, 93, 0, 20, null],
  ],
});
const rival = player({ id: "rival", name: "Rival", team: 1, hits: [[0, 2500, 93, 30, 70, 100]] });

const goals: Goal[] = [
  { id: "1", scorerId: "", scorerName: "Yo", scorerTeam: 0, time: 40, ballSpeed: 92, location: [0, 5120, 200] },
  { id: "2", scorerId: "", scorerName: "Rival", scorerTeam: 1, time: 90, ballSpeed: 60, location: [0, -5120, 200] },
  { id: "3", scorerId: "", scorerName: "Yo", scorerTeam: 0, time: 95, ballSpeed: 0, location: null },
];

describe("DrivingTable", () => {
  it("shows only the cars the game let us see, and says so", () => {
    render(<DrivingTable players={[me, rival]} />, { wrapper: MemoryRouter });
    const row = screen.getByText("Yo").closest("tr") as HTMLElement;
    const cells = within(row).getAllByRole("cell").map((cell) => cell.textContent);
    expect(cells).toEqual([
      "YoFennec", "52\u00a0km/h", "81\u00a0km/h", "4,3\u00a0km",
      "10%", "25%", "42%", "1500", "1611", "15%", "5%",
    ]);
    expect(screen.queryByText("Rival")).toBeNull();
    expect(screen.getByText("driving.note")).toBeDefined();
  });

  it("is not there for matches saved by older versions", () => {
    const { container } = render(<DrivingTable players={[player({}), rival]} />);
    expect(container.textContent).toBe("");
  });
});

describe("FieldMap", () => {
  const draw = (props: Partial<React.ComponentProps<typeof FieldMap>> = {}) =>
    render(
      <FieldMap players={[me, rival]} goals={goals} arena="stadium_p" localPlayerId="me" {...props} />,
    ).container;
  const count = (container: HTMLElement) => ({
    touches: container.querySelectorAll("svg circle[cx]").length,
    goals: container.querySelectorAll("svg rect[transform]").length,
  });

  it("starts with the local player and can show everybody", () => {
    const container = draw();
    expect(count(container)).toEqual({ touches: 3, goals: 1 });

    fireEvent.click(screen.getByRole("button", { name: "fieldMap.everyone" }));
    // The goal nobody located is not drawn anywhere.
    expect(count(container)).toEqual({ touches: 4, goals: 2 });

    fireEvent.click(screen.getByRole("button", { name: "Rival" }));
    expect(count(container)).toEqual({ touches: 1, goals: 1 });
  });

  it("chooses the local player even when it is known late", () => {
    const { container, rerender } = render(<FieldMap players={[me, rival]} goals={[]} arena={null} />);
    expect(count(container).touches).toBe(4);
    rerender(<FieldMap players={[me, rival]} goals={[]} arena={null} localPlayerId="me" />);
    expect(count(container).touches).toBe(3);
  });

  it("sums up the touches of each player", () => {
    draw();
    const cells = (name: string) =>
      within(screen.getByRole("button", { name }).closest("tr") as HTMLElement)
        .getAllByRole("cell")
        .map((cell) => cell.textContent);
    expect(cells("Yo")).toEqual(["100\u00a0km/h", "60\u00a0km/h", "67%"]);
    // Orange attacks the other way: a touch near its own goal.
    expect(cells("Rival")).toEqual(["70\u00a0km/h", "70\u00a0km/h", "0%"]);
  });

  it("puts blue's goal on the left", () => {
    const container = draw();
    const scored = container.querySelector("svg rect[transform]");
    expect(Number(scored?.getAttribute("x"))).toBeGreaterThan(4900);
  });

  it("stays away when there is nothing to place on this pitch", () => {
    expect(draw({ players: [player({})] }).textContent).toBe("");
    expect(draw({ arena: "HoopsStadium_P" }).textContent).toBe("");
  });
});
