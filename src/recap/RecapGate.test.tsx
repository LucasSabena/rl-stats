// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockRecaps } from "@/dev/mockRecap";
import { useRecapStore } from "@/stores/recapStore";
import { RecapGate } from "./RecapGate";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("./RecapPlayer", () => ({
  RecapPlayer: ({ recap }: { recap: { year: number } }) => <p>recap {recap.year}</p>,
}));

const year = mockRecaps[0].recap.year;
let playing: boolean;
let seen: boolean;

beforeEach(() => {
  playing = false;
  seen = false;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(year + 1, 0, 3) });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (command: string) => {
    if (command === "get_year_recaps") return [{ ...mockRecaps[0], seen }];
    if (command === "get_connection_status") {
      return { connected: playing, game_running: playing, reconnect_attempts: 0 };
    }
    return null;
  });
  useRecapStore.setState({ playing: null, at: 0 });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mount(canOpen = true) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecapGate canOpen={canOpen} />
    </QueryClientProvider>,
  );
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));

describe("RecapGate", () => {
  it("opens the year by itself, once", async () => {
    mount();
    await screen.findByText(`recap ${year}`);
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("mark_recap_seen", { year }),
    );
    act(() => useRecapStore.getState().close());
    act(() => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(screen.queryByText(/recap/)).toBeNull();
  });

  it("stays out of the way of a match, and of a year already seen", async () => {
    playing = true;
    mount();
    await settle();
    expect(useRecapStore.getState().playing).toBeNull();
    cleanup();
    playing = false;
    seen = true;
    mount();
    await settle();
    expect(useRecapStore.getState().playing).toBeNull();
  });

  it("waits in the tray until the window is looked at", async () => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    mount();
    await settle();
    expect(useRecapStore.getState().playing).toBeNull();
    focus.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("focus")));
    await screen.findByText(`recap ${year}`);
  });
});
