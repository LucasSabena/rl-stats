import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { Button } from "@/components/ui/Button";
import { invalidateMatchMood, useSetMatchMood } from "@/hooks/useSetMatchMood";
import { hidePrompt } from "@/lib/api";
import type { MoodKey } from "@/lib/moods";
import { useLiveStore } from "@/stores/liveStore";
import { PREVIEW_MATCH_ID, useMoodInboxStore, type PendingMood } from "@/stores/moodInboxStore";
import { MatchResultLine } from "./MatchResultLine";
import { MoodPicker } from "./MoodPicker";

interface MatchFinished {
  matchId: number;
  isTraining?: boolean;
  /** The question is off in Settings, or this match does not deserve one. */
  moodPrompt?: boolean;
  result?: PendingMood["result"];
  scoreFor?: number | null;
  scoreAgainst?: number | null;
}

/**
 * Matches still waiting for a mood, answered from a corner of the app without
 * covering anything. Every finished match lands here, also when the card over
 * the game is asking: whichever answers first closes the other.
 */
export function useMoodInboxEvents() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const { add, remove } = useMoodInboxStore.getState();
    const listeners = [
      listen<MatchFinished>("match-finished", ({ payload }) => {
        if (payload.isTraining || payload.moodPrompt === false) return;
        add({
          matchId: payload.matchId,
          result: payload.result ?? null,
          scoreFor: payload.scoreFor ?? null,
          scoreAgainst: payload.scoreAgainst ?? null,
        });
      }),
      listen<number>("focus-mood-saved", ({ payload }) => {
        invalidateMatchMood(queryClient, payload);
        remove(payload);
      }),
      listen<number>("mood-skipped", ({ payload }) => remove(payload)),
    ];
    return () => {
      for (const listener of listeners) void listener.then((unlisten) => unlisten(), () => {});
    };
  }, [queryClient]);
}

export function MoodInbox() {
  const items = useMoodInboxStore((state) => state.items);
  const inMatch = useLiveStore(
    (state) => state.connectionStatus === "connected" && state.currentMatch !== null,
  );
  const current = items[0];
  if (!current || (inMatch && current.matchId !== PREVIEW_MATCH_ID)) return null;
  return <MoodCard key={current.matchId} match={current} waiting={items.length - 1} />;
}

const DONE_MS = 550;

function MoodCard({ match, waiting }: { match: PendingMood; waiting: number }) {
  const { t } = useTranslation("mood");
  const { matchId } = match;
  const remove = useMoodInboxStore((state) => state.remove);
  const clear = useMoodInboxStore((state) => state.clear);
  const { mutate, isPending, isError } = useSetMatchMood();
  const [picked, setPicked] = useState<MoodKey | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const closeOverGame = () => void hidePrompt(matchId).catch(() => undefined);

  const save = (mood: MoodKey) => {
    setPicked(mood);
    const done = () => {
      timer.current = window.setTimeout(() => remove(matchId), DONE_MS);
    };
    if (matchId === PREVIEW_MATCH_ID) {
      done();
      return;
    }
    mutate(
      { matchId, mood },
      {
        onSuccess: () => {
          closeOverGame();
          done();
        },
        onError: (error) => {
          console.error("[mood] failed to save", error);
          setPicked(null);
        },
      },
    );
  };

  return (
    <section
      aria-label={t("question")}
      className="w-[360px] rounded-xl border border-border-default bg-bg-elevated p-4 shadow-level-4 animate-slide-in-up"
    >
      <h2 className="text-[15px] font-semibold text-text-primary">{t("question")}</h2>
      <MatchResultLine match={match} />
      <div className="-mx-1 mt-3">
        <MoodPicker value={picked} onChange={save} disabled={isPending || picked !== null} />
      </div>
      {isError && (
        <p role="alert" className="mt-2 text-[13px] text-accent-danger">
          {t("error")}
        </p>
      )}
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-xs text-text-muted">
          {waiting > 0 && t("waiting", { count: waiting })}
        </span>
        <span className="flex gap-1">
          {waiting > 0 && (
            <Button variant="ghost" size="sm" onClick={clear}>
              {t("skipAll")}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              closeOverGame();
              remove(matchId);
            }}
          >
            {t("skip")}
          </Button>
        </span>
      </div>
    </section>
  );
}
