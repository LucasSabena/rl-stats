import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { MoodPicker } from "@/components/mood/MoodPicker";
import { MatchResultLine } from "@/components/mood/MatchResultLine";
import { usePromptNav } from "@/hooks/usePromptNav";
import { useSetMatchMood } from "@/hooks/useSetMatchMood";
import { MOODS, type MoodKey } from "@/lib/moods";
import { cn } from "@/lib/utils";
import { PREVIEW_MATCH_ID, type PendingMood } from "@/stores/moodInboxStore";

/** Long enough to see the face you picked, short enough not to wait for it. */
const DONE_MS = 550;

export type PromptOutcome = "saved" | "skipped" | "ignored";

interface MoodPromptProps {
  match: PendingMood;
  timeoutSecs: number;
  /** False when the game keeps the controller: mouse and right stick only. */
  takeFocus: boolean;
  onDone: (matchId: number, outcome: PromptOutcome) => void;
}

/**
 * The question over the game. It never blocks: ignoring it lets it fade on its
 * own and the match keeps waiting in the desktop app.
 */
export function MoodPrompt({ match, timeoutSecs, takeFocus, onDone }: MoodPromptProps) {
  const { t } = useTranslation(["mood", "prompt"]);
  const { matchId } = match;
  const { mutate, isPending } = useSetMatchMood();
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState<MoodKey | null>(null);
  const [answered, setAnswered] = useState(false);
  const saving = useRef(false);

  const finish = useCallback(
    (outcome: PromptOutcome) => {
      if (!saving.current) onDone(matchId, outcome);
    },
    [matchId, onDone],
  );

  const save = useCallback(
    (mood: MoodKey) => {
      if (saving.current) return;
      saving.current = true;
      setAnswered(true);
      setFailed(false);
      setPicked(mood);
      const close = () => window.setTimeout(() => onDone(matchId, "saved"), DONE_MS);
      if (matchId === PREVIEW_MATCH_ID) {
        close();
        return;
      }
      mutate(
        { matchId, mood },
        {
          onSuccess: close,
          onError: (error) => {
            console.error("[mood] failed to save", error);
            saving.current = false;
            setPicked(null);
            setFailed(true);
          },
        },
      );
    },
    [matchId, mutate, onDone],
  );

  const { index, setIndex, hold } = usePromptNav({
    count: MOODS.length,
    // From the middle every face is two steps away at most.
    initialIndex: 2,
    onAccept: (i) => save(MOODS[i]),
    onDismiss: () => finish("skipped"),
    disabled: isPending || picked !== null,
    inGame: !takeFocus,
  });

  // Once the player answers, a slow write or a retry gets all the time it needs.
  const counting = timeoutSecs > 0 && !answered;
  useEffect(() => {
    if (!counting) return;
    const timer = window.setTimeout(() => finish("ignored"), timeoutSecs * 1000);
    return () => window.clearTimeout(timer);
  }, [counting, timeoutSecs, finish]);

  return (
    <div className="h-screen w-screen overflow-hidden p-2">
      <section
        aria-label={t("mood:question")}
        className="dark relative flex h-full flex-col justify-between overflow-hidden rounded-2xl border border-border-highlight bg-bg-surface px-5 pb-4 pt-4 text-text-primary animate-prompt-in"
      >
        <header className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold leading-tight">{t("mood:question")}</h2>
            <MatchResultLine match={match} className="mt-0.5" />
          </div>
          <button
            type="button"
            onClick={() => finish("skipped")}
            aria-label={t("mood:skip")}
            className="-mr-1.5 -mt-1 rounded-md p-1.5 text-text-secondary hover:bg-surface-hover hover:text-text-primary"
          >
            <X size={18} />
          </button>
        </header>

        <MoodPicker
          size="lg"
          value={picked ?? MOODS[index]}
          onChange={save}
          onHover={(mood) => setIndex(MOODS.indexOf(mood))}
          disabled={isPending || picked !== null}
          hold={hold > 0 ? hold : 0}
        />

        <footer className="text-center text-[13px]">
          {failed ? (
            <p role="alert" className="text-accent-danger">
              {t("mood:error")}
            </p>
          ) : (
            <p className={cn("text-text-secondary", picked && "invisible")}>
              {t(takeFocus ? "prompt:hints.focus" : "prompt:hints.inGame")}
            </p>
          )}
        </footer>

        {counting && (
          <div
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-1 origin-left bg-accent-primary animate-countdown"
            style={{ animationDuration: `${timeoutSecs}s` }}
          />
        )}
      </section>
    </div>
  );
}
