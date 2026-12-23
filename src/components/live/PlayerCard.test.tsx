// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PlayerCard } from "./PlayerCard";
import type { Player } from "@/lib/types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "es" } }),
}));
vi.mock("@/hooks/useFriends", () => ({ useFriends: () => ({ data: [] }) }));

afterEach(cleanup);

const player: Player = {
  id: "Epic|2|0", name: "Rival", team: 1,
  score: 120, goals: 1, shots: 2, assists: 0, saves: 0, demos: 0, touches: 9,
  boostAmount: null, speed: null, car: "body_octane",
};

describe("PlayerCard", () => {
  it("does not make up the boost and speed of a rival", () => {
    render(<PlayerCard player={player} />, { wrapper: MemoryRouter });
    expect(screen.getByText("Octane")).toBeDefined();
    expect(screen.getAllByText("—")).toHaveLength(2);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("shows an empty tank as empty", () => {
    render(<PlayerCard player={{ ...player, boostAmount: 0, speed: 0 }} />, { wrapper: MemoryRouter });
    expect(screen.getByText("0%")).toBeDefined();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("0");
  });
});
