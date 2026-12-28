// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EpicTotals as Totals } from "@/lib/api";
import { useUIStore } from "@/stores/uiStore";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => {} },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "es", exists: () => false } }),
}));

const { EpicTotals } = await import("./EpicTotals");

const REPORT: Totals = {
  matches: 5120,
  firstMatch: "2017-03-04",
  lastMatch: "2026-12-20",
  daysPlayed: 640,
  ranked: 3100,
  duel: 50,
  doubles: 2000,
  standard: 900,
  soloStandard: 0,
  premiumPasses: null,
  trades: 12,
  cratesOpened: null,
  items: 400,
  itemsEver: 900,
  updated: "2026-12-23",
};
let saved: Totals | null;
let refuse: boolean;

beforeEach(() => {
  saved = null;
  refuse = false;
  invoke.mockImplementation(async (command: string) => {
    if (command === "get_epic_totals") return saved;
    if (command === "save_epic_report") {
      if (refuse) throw "notAReport";
      saved = REPORT;
    }
    if (command === "delete_epic_totals") saved = null;
    return null;
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <EpicTotals />
    </QueryClientProvider>,
  );
const choose = async () =>
  fireEvent.change(await screen.findByLabelText("epic.choose", { selector: "input" }), {
    target: { files: [new File([new Uint8Array([37, 80])], "report.pdf")] },
  });

it("explains how to get the report, and shows its totals once chosen", async () => {
  show();
  await screen.findByText("epic.hint");
  await choose();
  await screen.findByText("epic.byMode");
  expect(invoke.mock.calls.find(([name]) => name === "save_epic_report")?.[1]).toEqual({
    pdf: [37, 80],
  });
  // 3100 ranked less the 2950 of the modes the report names.
  expect(screen.getByText("epic.others").parentElement?.textContent).toContain("150");
  expect(screen.queryByText("playlists.soloStandard")).toBeNull();
  expect(screen.queryByText("epic.passes")).toBeNull();
  expect(screen.queryByText("epic.ask")).toBeNull();
});

it("says so when the file is another PDF", async () => {
  refuse = true;
  show();
  await choose();
  await waitFor(() =>
    expect(useUIStore.getState().toastQueue.some(({ title }) => title === "epic.notAReport")).toBe(true),
  );
});

it("forgets the totals after asking", async () => {
  saved = REPORT;
  show();
  fireEvent.click(await screen.findByLabelText("pastMatches:epic.forget"));
  fireEvent.click(await screen.findByText("pastMatches:epic.forget"));
  await screen.findByText("epic.hint");
});
