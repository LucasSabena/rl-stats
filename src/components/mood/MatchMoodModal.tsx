import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { MoodPicker } from "@/components/mood/MoodPicker";
import { invalidateMatchMood, useSetMatchMood } from "@/hooks/useSetMatchMood";
import { useUIStore } from "@/stores/uiStore";
import { MOODS, type MoodKey } from "@/lib/moods";

interface MatchFinishedPayload {
  matchId: number;
  isTraining?: boolean;
  status?: string;
  promptShown?: boolean;
}

/** Hosts the latest unanswered question while focus belongs to the desktop app. */
export function MatchMoodModal() {
  const [matchId, setMatchId] = useState<number | null>(null);
  const queryClient = useQueryClient();

  useEffect(() => {
    let disposed = false;
    let latestMatchId: number | null = null;
    let deferredMatchId: number | null = null;
    let savedFocusMatchId: number | null = null;

    const listeners = [
      listen<MatchFinishedPayload>("match-finished", ({ payload }) => {
        if (disposed || payload.isTraining || payload.status === "cancelled") return;
        if (typeof payload.matchId !== "number") return;
        latestMatchId = payload.matchId;
        if (latestMatchId !== savedFocusMatchId && (!payload.promptShown || latestMatchId === deferredMatchId)) {
          setMatchId(latestMatchId);
        }
      }),
      listen<number>("mood-prompt-deferred", ({ payload }) => {
        if (disposed || payload === savedFocusMatchId) return;
        deferredMatchId = payload;
        if (latestMatchId === null || latestMatchId === payload) setMatchId(payload);
      }),
      listen<number>("focus-mood-saved", ({ payload }) => {
        if (disposed) return;
        savedFocusMatchId = payload;
        invalidateMatchMood(queryClient, payload);
        setMatchId((current) => current === payload ? null : current);
      }),
    ];

    return () => {
      disposed = true;
      for (const listener of listeners) void listener.then((unlisten) => unlisten(), () => {});
    };
  }, [queryClient]);

  if (matchId === null) return null;
  return (
    <RateMatch
      key={matchId}
      matchId={matchId}
      onClose={() => setMatchId((current) => current === matchId ? null : current)}
    />
  );
}

function RateMatch({ matchId, onClose }: { matchId: number; onClose: () => void }) {
  const { t } = useTranslation(["mood", "prompt"]);
  const [selected, setSelected] = useState<MoodKey | null>(null);
  const saving = useRef(false);
  const { mutate, isPending, error } = useSetMatchMood();
  const addToast = useUIStore((state) => state.addToast);

  const close = () => {
    if (!saving.current) onClose();
  };

  const save = (mood: MoodKey) => {
    if (saving.current) return;
    saving.current = true;
    setSelected(mood);
    mutate(
      { matchId, mood },
      {
        onSuccess: () => {
          addToast({
            type: "success",
            title: t("mood:toast.saved"),
            message: t("mood:toast.savedMessage"),
          });
          onClose();
        },
        onError: (error) => {
          saving.current = false;
          console.error("[mood] failed to save match mood", error);
        },
      },
    );
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !/^[1-5]$/.test(event.key)) return;
      event.preventDefault();
      save(MOODS[Number(event.key) - 1]);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <Modal
      isOpen
      onClose={close}
      title={t("mood:modal.title")}
      description={t("mood:modal.description")}
      size="sm"
      footer={
        <div className="flex items-center justify-end">
          <Button variant="ghost" onClick={close} disabled={isPending}>
            {t("mood:modal.skip")}
          </Button>
        </div>
      }
    >
      <div className="py-2">
        <MoodPicker value={selected} onChange={save} size="lg" disabled={isPending} />
        {isPending && (
          <p role="status" className="mt-3 text-center text-xs text-text-secondary">
            {t("prompt:saving")}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 text-center text-xs text-accent-danger">
            {t("mood:modal.error")} {error.message}
          </p>
        )}
      </div>
    </Modal>
  );
}
