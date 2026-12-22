// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMoodInboxStore } from "@/stores/moodInboxStore";
import { MoodInbox, useMoodInboxEvents } from "./MoodInbox";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${Object.values(options).join(" ")}` : key,
    i18n: { language: "es" },
  }),
}));

const mocks = vi.hoisted(() => ({
  handlers: {} as Record<string, (event: { payload: unknown }) => void>,
  setMatchMood: vi.fn(async () => undefined as unknown),
  hidePrompt: vi.fn(async () => undefined),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (event: { payload: unknown }) => void) => {
    mocks.handlers[event] = handler;
    return Promise.resolve(() => undefined);
  }),
}));
vi.mock("@/lib/api", () => ({ setMatchMood: mocks.setMatchMood, hidePrompt: mocks.hidePrompt }));

function Host() {
  useMoodInboxEvents();
  return <MoodInbox />;
}

const send = (event: string, payload: unknown) => act(() => mocks.handlers[event]({ payload }));
const face = (mood: string) => screen.getByRole("radio", { name: `mood:options.${mood}` });
const settle = (ms = 700) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe("MoodInbox", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    useMoodInboxStore.setState({ items: [] });
    mocks.setMatchMood.mockReset().mockResolvedValue(undefined);
    mocks.hidePrompt.mockClear();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Host />
      </QueryClientProvider>,
    );
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("asks about a finished match and saves the answer", async () => {
    expect(screen.queryByText("question")).toBeNull();
    send("match-finished", { matchId: 42, result: "loss", scoreFor: 1, scoreAgainst: 4 });
    expect(screen.getByText("result.loss 1-4")).toBeDefined();

    fireEvent.click(face("angry"));
    await settle();
    expect(mocks.setMatchMood).toHaveBeenCalledExactlyOnceWith(42, "angry");
    expect(mocks.hidePrompt).toHaveBeenCalledWith(42);
    expect(screen.queryByText("question")).toBeNull();
  });

  it("keeps every unanswered match, newest first", async () => {
    send("match-finished", { matchId: 1, result: "win", scoreFor: 2, scoreAgainst: 0 });
    send("match-finished", { matchId: 2, result: "draw", scoreFor: 1, scoreAgainst: 1 });
    expect(screen.getByText("result.draw 1-1")).toBeDefined();
    expect(screen.getByText("waiting 1")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "skip" }));
    expect(screen.getByText("result.win 2-0")).toBeDefined();
    expect(mocks.setMatchMood).not.toHaveBeenCalled();
  });

  it("does not ask for training, or with the question off", () => {
    send("match-finished", { matchId: 1, isTraining: true });
    send("match-finished", { matchId: 2, moodPrompt: false });
    expect(screen.queryByText("question")).toBeNull();
  });

  it("stops asking once the card over the game was answered or skipped", () => {
    send("match-finished", { matchId: 8, promptShown: true });
    send("match-finished", { matchId: 9, promptShown: true });
    send("focus-mood-saved", 9);
    expect(useMoodInboxStore.getState().items.map((item) => item.matchId)).toEqual([8]);
    send("mood-skipped", 8);
    expect(screen.queryByText("question")).toBeNull();
  });

  it("stays open to try again when saving fails", async () => {
    mocks.setMatchMood.mockRejectedValueOnce(new Error("locked"));
    send("match-finished", { matchId: 3 });
    fireEvent.click(face("happy"));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("error");
    fireEvent.click(face("happy"));
    await settle();
    expect(mocks.setMatchMood).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("question")).toBeNull();
  });

  it("never saves the sample match", async () => {
    act(() => useMoodInboxStore.getState().preview());
    fireEvent.click(face("happy"));
    await settle();
    expect(mocks.setMatchMood).not.toHaveBeenCalled();
    expect(screen.queryByText("question")).toBeNull();
  });
});
