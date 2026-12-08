// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { invalidateMatchMood } from "@/hooks/useSetMatchMood";
import { MatchMoodModal } from "./MatchMoodModal";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "es" } }),
}));

type Handler = (event: { payload: Record<string, unknown> | number }) => void;
const handlers: Record<string, Handler> = {};

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, cb: Handler) => {
    handlers[event] = cb;
    return Promise.resolve(() => undefined);
  }),
}));

const mutateMock = vi.fn(
  (_vars: unknown, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.(),
);

vi.mock("@/hooks/useSetMatchMood", () => ({
  invalidateMatchMood: vi.fn(),
  useSetMatchMood: () => ({
    mutate: mutateMock,
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  }),
}));

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => cleanup());

function renderModal() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MatchMoodModal />
    </QueryClientProvider>,
  );
}

describe("MatchMoodModal", () => {
  beforeEach(() => {
    mutateMock.mockClear();
    for (const key of Object.keys(handlers)) delete handlers[key];
  });

  it("opens on match-finished and saves the picked mood", async () => {
    renderModal();
    await flush();

    expect(screen.queryByText("mood:modal.title")).toBeNull();

    await act(async () => {
      handlers["match-finished"]({ payload: { matchId: 42, isTraining: false } });
    });
    expect(screen.getByText("mood:modal.title")).toBeDefined();

    fireEvent.click(screen.getByRole("radio", { name: "mood:options.happy" }));
    expect(mutateMock).toHaveBeenCalledWith(
      { matchId: 42, mood: "happy" },
      expect.anything(),
    );
    // Saved successfully → the modal closes itself.
    expect(screen.queryByText("mood:modal.title")).toBeNull();
  });

  it("stays closed when the mood question is turned off", async () => {
    renderModal();
    await flush();

    await act(async () => {
      handlers["match-finished"]({ payload: { matchId: 7, isTraining: false, moodPrompt: false } });
    });
    expect(screen.queryByText("mood:modal.title")).toBeNull();
  });

  it("closes itself without saving after the configured timeout", async () => {
    vi.useFakeTimers();
    try {
      renderModal();
      await flush();

      await act(async () => {
        handlers["match-finished"]({
          payload: { matchId: 9, isTraining: false, promptTimeoutSecs: 5 },
        });
      });
      expect(screen.getByText("mood:modal.title")).toBeDefined();

      await act(async () => {
        vi.advanceTimersByTime(4_900);
      });
      expect(screen.getByText("mood:modal.title")).toBeDefined();

      await act(async () => {
        vi.advanceTimersByTime(200);
      });
      expect(screen.queryByText("mood:modal.title")).toBeNull();
      expect(mutateMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores training matches", async () => {
    renderModal();
    await flush();

    await act(async () => {
      handlers["match-finished"]({ payload: { matchId: 7, isTraining: true } });
    });
    expect(screen.queryByText("mood:modal.title")).toBeNull();
  });

  it("keeps the pending prompt when the next match starts", async () => {
    renderModal();
    await flush();

    await act(async () => {
      handlers["match-finished"]({ payload: { matchId: 9, isTraining: false } });
    });
    expect(screen.getByText("mood:modal.title")).toBeDefined();

    // Unlike the focus window over the game, the in-app modal waits: the
    // player can still rate the previous match after queueing the next one.
    await act(async () => {
      handlers["match-started"]?.({ payload: {} });
    });
    expect(screen.getByText("mood:modal.title")).toBeDefined();
    expect(mutateMock).not.toHaveBeenCalled();
  });

  it("stands down when the focus prompt window handles the match", async () => {
    renderModal();
    await flush();

    await act(async () => {
      handlers["match-finished"]({ payload: { matchId: 10, isTraining: false, promptShown: true } });
    });
    expect(screen.queryByText("mood:modal.title")).toBeNull();
    expect(mutateMock).not.toHaveBeenCalled();
  });

  it("lets the player answer after the focus prompt gives way to the next match", async () => {
    renderModal();
    await flush();

    act(() => {
      handlers["match-finished"]({ payload: { matchId: 10, promptShown: true } });
      handlers["mood-prompt-deferred"]({ payload: 10 });
    });
    fireEvent.click(screen.getByRole("radio", { name: "mood:options.angry" }));
    expect(mutateMock).toHaveBeenCalledWith({ matchId: 10, mood: "angry" }, expect.anything());
  });

  it("removes the deferred question when a save from the focus window finishes", async () => {
    renderModal();
    await flush();

    act(() => {
      handlers["match-finished"]({ payload: { matchId: 10, promptShown: true } });
      handlers["mood-prompt-deferred"]({ payload: 10 });
    });
    expect(screen.getByText("mood:modal.title")).toBeDefined();
    act(() => {
      handlers["focus-mood-saved"]({ payload: 10 });
    });
    expect(screen.queryByText("mood:modal.title")).toBeNull();
    expect(invalidateMatchMood).toHaveBeenCalledWith(expect.any(QueryClient), 10);
  });

  it("keeps the question if the game closes before match-finished arrives", async () => {
    renderModal();
    await flush();

    act(() => {
      handlers["match-finished"]({ payload: { matchId: 9, promptShown: true } });
      handlers["mood-prompt-deferred"]({ payload: 10 });
      handlers["match-finished"]({ payload: { matchId: 10, promptShown: true } });
    });
    fireEvent.click(screen.getByRole("radio", { name: "mood:options.happy" }));
    expect(mutateMock).toHaveBeenCalledWith({ matchId: 10, mood: "happy" }, expect.anything());
  });
});
