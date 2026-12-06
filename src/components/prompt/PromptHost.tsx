import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  availableMonitors,
  cursorPosition,
  primaryMonitor,
} from "@tauri-apps/api/window";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { MoodPrompt } from "@/components/prompt/MoodPrompt";
import { useSettings } from "@/hooks/useSettings";
import { getPendingPrompt, hidePrompt } from "@/lib/api";

interface PromptOpenPayload {
  kind: string;
  match_id?: number;
  matchId?: number;
}

function promptMatchId(payload: PromptOpenPayload | null) {
  return payload?.match_id ?? payload?.matchId;
}

/** Prompt window content size (must match the Rust builder). */
const PROMPT_W = 560;
const PROMPT_H = 480;

/**
 * Center the window on the monitor holding the mouse cursor (usually the
 * game monitor). Tauri's builder `center()` targets the primary display,
 * which strands the prompt on the wrong screen for multi-monitor players
 * (focus leaves the game, nothing visible where they look).
 */
async function placeOnCursorMonitor(): Promise<void> {
  try {
    const cursor = await cursorPosition();
    const monitors = await availableMonitors();
    const target =
      monitors.find((m) => {
        const px = m.position.x;
        const py = m.position.y;
        return (
          cursor.x >= px &&
          cursor.x < px + m.size.width &&
          cursor.y >= py &&
          cursor.y < py + m.size.height
        );
      }) ??
      (await primaryMonitor()) ??
      null;
    if (!target) return;
    const scale = target.scaleFactor || 1;
    const x = target.position.x + (target.size.width - PROMPT_W * scale) / 2;
    const y = target.position.y + (target.size.height - PROMPT_H * scale) / 2;
    await getCurrentWindow().setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
    console.info("[prompt] placed on cursor monitor");
  } catch {
    // Best effort: builder center() already gave a sane default.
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
        setPayload((current) => promptMatchId(current) === promptMatchId(payload) ? null : current);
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

  const hide = useCallback((matchId: number) => {
    void hidePrompt(matchId).catch((error) => {
      console.error("[prompt] failed to hide", error);
    });
  }, []);

  if (!payload) {
    return null;
  }

  if (payload.kind === "mood") {
    const matchId = promptMatchId(payload);
    if (typeof matchId !== "number") return null;
    return (
      <MoodPrompt
        key={matchId}
        matchId={matchId}
        timeoutSecs={settings?.promptTimeoutSecs ?? 30}
        onDone={hide}
      />
    );
  }

  return null;
}
