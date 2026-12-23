// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ImportProgress } from "@/lib/api";

const invoke = vi.fn();
const handlers: ((event: { payload: ImportProgress }) => void)[] = [];
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_: string, handler: (typeof handlers)[number]) => {
    handlers.push(handler);
    return () => {};
  },
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => {} },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "es", exists: () => false } }),
}));

const { PastMatches } = await import("./PastMatches");

const progress: ImportProgress = {
  source: null,
  running: false,
  total: 0,
  done: 0,
  added: 0,
  linked: 0,
  unusable: 0,
  notMine: 0,
  otherAccounts: [],
  waitingUntil: null,
  error: null,
};

let current = progress;
const tell = (payload: ImportProgress) => {
  current = payload;
  handlers[0]({ payload });
};

const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);

beforeEach(() => {
  current = progress;
  invoke.mockImplementation(async (command: string) => {
    if (command === "get_history_import") {
      return {
        progress: current,
        totals: { added: 0, linked: 0, oldest: null, newest: null },
        folders: [],
        replays: 3,
        hasBallchasingKey: false,
      };
    }
    if (command === "get_settings_cmd") {
      return { local_primary_id: "Epic|a|0", linked_player_ids: ["PS4|b|0"] };
    }
    return null;
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <PastMatches />
      </MemoryRouter>
    </QueryClientProvider>,
  );
});

afterEach(() => {
  cleanup();
  invoke.mockReset();
  handlers.length = 0;
});

it("sends the key of ballchasing.com once there is one", async () => {
  const key = await screen.findByLabelText("pastMatches:ballchasing.key");
  fireEvent.change(key, { target: { value: " my-key " } });
  fireEvent.submit(key.closest("form")!);
  await waitFor(() => expect(calls("import_ballchasing").at(-1)?.[1]).toEqual({ key: "my-key" }));
});

it("shows how it goes and lets the player claim another account", async () => {
  await screen.findByLabelText("pastMatches:ballchasing.key");
  const step = { ...progress, source: "replay" as const, total: 3, done: 1, running: true };
  tell(step);
  expect((await screen.findByRole("progressbar")).getAttribute("aria-valuenow")).toBe("1");

  const old = { primaryId: "Steam|1|0", name: "Old me", matches: 2 };
  tell({ ...step, done: 3, running: false, otherAccounts: [old] });
  fireEvent.click(await screen.findByText("accounts.mine"));
  await waitFor(() =>
    expect(calls("set_settings_cmd").at(-1)?.[1]).toEqual({
      settings: { linked_player_ids: ["PS4|b|0", "Steam|1|0"] },
    }),
  );
});
