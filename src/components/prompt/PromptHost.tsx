import { useCallback, useEffect, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import {
  availableMonitors,
  cursorPosition,
  getCurrentWindow,
  primaryMonitor,
} from "@tauri-apps/api/window";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { MoodPrompt, type PromptOutcome } from "@/components/prompt/MoodPrompt";
import { useSettings } from "@/hooks/useSettings";
import { getPendingPrompt, hidePrompt } from "@/lib/api";

type PromptOpenPayload = NonNullable<Awaited<ReturnType<typeof getPendingPrompt>>>;

/** Prompt window width (must match the Rust builder). */
const PROMPT_W = 600;
/** Top of the screen: clear of the scoreboard and of the game's own buttons. */
const TOP_MARGIN = 0.04;

/**
 * Put the window at the top of the monitor holding the mouse cursor, which is
 * usually the one with the game. The builder only knows the primary display.
 */
async function placeOnCursorMonitor(): Promise<void> {
  try {
    const cursor = await cursorPosition();
    const monitors = await availableMonitors();
    const target =
      monitors.find(({ position, size }) => {
        return (
          cursor.x >= position.x &&
          cursor.x < position.x + size.width &&
          cursor.y >= position.y &&
          cursor.y < position.y + size.height
        );
      }) ?? (await primaryMonitor());
    if (!target) return;
    const width = PROMPT_W * (target.scaleFactor || 1);
    await getCurrentWindow().setPosition(
      new PhysicalPosition(
        Math.round(target.position.x + (target.size.width - width) / 2),
        Math.round(target.position.y + target.size.height * TOP_MARGIN),
      ),
    );
  } catch {
    // Best effort: the builder already left it in a sane place.
  }
}

/**
 * Root component of the `prompt` window (see `App.tsx`).
 *
 * Generic by design: the backend opens the window with `{ kind, match_id }`
 * and the host renders the matching prompt — mood today, anything else
 * tomorrow. Unknown kinds render nothing (the window stays hidden anyway).
 * `prompt-close` (or a new `prompt-open`) resets the state.
 */
export function PromptHost() {
  const [payload, setPayload] = useState<PromptOpenPayload | null>(null);
  const { data: settings } = useSettings();

  useEffect(() => {
    let cancelled = false;
    let receivedEvent = false;

    function open(next: PromptOpenPayload) {
      void placeOnCursorMonitor();
      setPayload(next);
    }

    const listeners = [
      listen<PromptOpenPayload>("prompt-open", ({ payload }) => {
        if (cancelled) return;
        receivedEvent = true;
        open(payload);
      }),
      listen<PromptOpenPayload>("prompt-close", ({ payload }) => {
        if (cancelled) return;
        receivedEvent = true;
        setPayload((current) => (current?.match_id === payload.match_id ? null : current));
      }),
    ];

    // Recover an open sent before mount without overwriting a newer event.
    void Promise.all(listeners).then(async () => {
      if (cancelled || receivedEvent) return;
      const pending = await getPendingPrompt();
      if (!cancelled && !receivedEvent && pending) open(pending);
    }).catch(() => {});

    return () => {
      cancelled = true;
      for (const listener of listeners) void listener.then((unlisten) => unlisten(), () => {});
    };
  }, []);

  const finish = useCallback((matchId: number, outcome: PromptOutcome) => {
    if (outcome === "skipped") void emitTo("main", "mood-skipped", matchId);
    void hidePrompt(matchId).catch((error) => {
      console.error("[prompt] failed to hide", error);
    });
  }, []);

  if (payload?.kind !== "mood" || typeof payload.match_id !== "number") return null;
  return (
    <MoodPrompt
      key={payload.match_id}
      match={{
        matchId: payload.match_id,
        result: payload.result,
        scoreFor: payload.score_for,
        scoreAgainst: payload.score_against,
      }}
      takeFocus={payload.take_focus}
      timeoutSecs={settings?.promptTimeoutSecs ?? 30}
      onDone={finish}
    />
  );
}
