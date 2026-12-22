// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import { MoodPrompt } from "./MoodPrompt";
import type { PendingMood } from "@/stores/moodInboxStore";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "es" } }),
}));

const mutateMock = vi.fn(
  (_vars: unknown, opts?: { onSuccess?: () => void; onError?: (e: unknown) => void }) =>
    opts?.onSuccess?.(),
);

const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

vi.mock("@/hooks/useSetMatchMood", () => ({
  useSetMatchMood: () => ({
    mutate: mutateMock,
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  }),
}));

afterEach(() => cleanup());

const match = (matchId: number): PendingMood => ({
  matchId,
  result: "win",
  scoreFor: 3,
  scoreAgainst: 1,
});

/** The picked face stays a moment on screen before the card closes. */
const afterGoodbye = () => act(() => void vi.advanceTimersByTime(600));

describe("MoodPrompt", () => {
  beforeEach(() => {
    mutateMock.mockClear();
    consoleError.mockClear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves the keyboard-selected mood and finishes", () => {
    const onDone = vi.fn();
    render(<MoodPrompt match={match(11)} takeFocus timeoutSecs={30} onDone={onDone} />);

    expect(screen.getByText("mood:question")).toBeDefined();
    expect(screen.getByText("prompt:hints.focus")).toBeDefined();

    // Past the warmup window, so accept/dismiss are armed.
    act(() => {
      vi.advanceTimersByTime(700);
    });
    act(() => {
      fireEvent.keyDown(window, { key: "ArrowRight" });
      fireEvent.keyDown(window, { key: "ArrowRight" });
    });
    act(() => {
      fireEvent.keyDown(window, { key: "Enter" });
    });

    // The cursor starts on the middle face.
    expect(mutateMock).toHaveBeenCalledWith(
      { matchId: 11, mood: "very_angry" },
      expect.anything(),
    );
    afterGoodbye();
    expect(onDone).toHaveBeenCalledExactlyOnceWith(11, "saved");
  });

  it("ignores accept while the player is still holding game inputs", () => {
    const onDone = vi.fn();
    render(<MoodPrompt match={match(15)} takeFocus timeoutSecs={30} onDone={onDone} />);

    // Warmup window: the held boost/jump from the match must not answer the
    // prompt before the player even sees it.
    act(() => {
      fireEvent.keyDown(window, { key: "Enter" });
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(mutateMock).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();

    // A deliberate mouse click still works immediately.
    fireEvent.click(screen.getByRole("radio", { name: "mood:options.happy" }));
    expect(mutateMock).toHaveBeenCalledWith(
      { matchId: 15, mood: "happy" },
      expect.anything(),
    );
    afterGoodbye();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("saves on mouse click after hover", () => {
    const onDone = vi.fn();
    render(<MoodPrompt match={match(12)} takeFocus timeoutSecs={30} onDone={onDone} />);

    const face = screen.getByRole("radio", { name: "mood:options.angry" });
    fireEvent.mouseEnter(face);
    expect(face.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(face);

    expect(mutateMock).toHaveBeenCalledWith(
      { matchId: 12, mood: "angry" },
      expect.anything(),
    );
    afterGoodbye();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("dismisses without saving on Escape", () => {
    const onDone = vi.fn();
    render(<MoodPrompt match={match(13)} takeFocus timeoutSecs={30} onDone={onDone} />);

    act(() => {
      vi.advanceTimersByTime(700);
    });
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(mutateMock).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledExactlyOnceWith(13, "skipped");
  });

  it("auto-dismisses without saving when the timeout expires", () => {
    const onDone = vi.fn();
    render(<MoodPrompt match={match(14)} takeFocus timeoutSecs={10} onDone={onDone} />);

    act(() => {
      vi.advanceTimersByTime(11_000);
    });
    expect(mutateMock).not.toHaveBeenCalled();
    // Not an answer: the match keeps waiting in the desktop app.
    expect(onDone).toHaveBeenCalledExactlyOnceWith(14, "ignored");
  });

  it("waits for a save at the deadline and keeps the prompt available if it fails", () => {
    const onDone = vi.fn();
    mutateMock.mockImplementationOnce(() => undefined);
    render(<MoodPrompt match={match(21)} takeFocus timeoutSecs={5} onDone={onDone} />);

    act(() => vi.advanceTimersByTime(4_950));
    const face = screen.getByRole("radio", { name: "mood:options.happy" });
    fireEvent.click(face);
    fireEvent.click(face);
    expect(mutateMock).toHaveBeenCalledTimes(1);

    act(() => vi.advanceTimersByTime(1_000));
    expect(onDone).not.toHaveBeenCalled();
    act(() => mutateMock.mock.calls[0][1]?.onError?.(new Error("Test failure")));
    expect(screen.getByRole("alert").textContent).toBe("mood:error");
    fireEvent.click(face);
    afterGoodbye();
    expect(onDone).toHaveBeenCalledExactlyOnceWith(21, "saved");
  });

  it("never writes the sample match of the settings page", () => {
    const onDone = vi.fn();
    render(<MoodPrompt match={match(0)} takeFocus={false} timeoutSecs={30} onDone={onDone} />);
    fireEvent.click(screen.getByRole("radio", { name: "mood:options.happy" }));
    afterGoodbye();
    expect(mutateMock).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledExactlyOnceWith(0, "saved");
  });

  it("explains the right stick when the game keeps the controller", () => {
    render(<MoodPrompt match={match(5)} takeFocus={false} timeoutSecs={30} onDone={vi.fn()} />);
    expect(screen.getByText("prompt:hints.inGame")).toBeDefined();
  });
});
