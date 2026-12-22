import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useLiveStore } from "@/stores/liveStore";
import { useUpdateStore } from "@/stores/updateStore";
import { ReleaseNotes } from "./ReleaseNotes";

/**
 * The new version, installed right from where it is announced. Waits for the
 * match to end: nobody wants to read release notes at 0:30 on the clock.
 */
export function UpdateNotice() {
  const { t } = useTranslation("common");
  const { phase, version, notes, progress, error, dismissed, install, cancel, dismiss } =
    useUpdateStore();
  const inMatch = useLiveStore(
    (state) => state.connectionStatus === "connected" && state.currentMatch !== null,
  );

  const busy = phase === "downloading" || phase === "installing";
  const visible = version !== null && (busy || ((phase === "available" || phase === "error") && !dismissed && !inMatch));
  if (!visible) return null;

  return (
    <section
      aria-label={t("update.available")}
      className="w-[360px] rounded-xl border border-border-default bg-bg-elevated p-4 shadow-level-4 animate-slide-in-up"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-text-primary">{t("update.title", { version })}</h2>
          <p className="mt-0.5 text-[13px] text-text-muted" aria-live="polite">
            {phase === "downloading"
              ? progress === null
                ? t("update.downloading")
                : t("update.downloadingProgress", { progress })
              : phase === "installing"
                ? t("update.installing")
                : phase === "error" && error
                  ? t(`update.errors.${error.kind}`)
                  : t("update.hint")}
          </p>
        </div>
        {!busy && (
          <button
            type="button"
            onClick={dismiss}
            aria-label={t("update.later")}
            className="-mr-1 -mt-1 rounded-md p-1 text-text-muted hover:bg-surface-hover hover:text-text-primary"
          >
            <X size={15} />
          </button>
        )}
      </div>

      {busy ? (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress ?? undefined}
          className="mt-4 h-1.5 overflow-hidden rounded-full bg-border-default"
        >
          <div
            className={
              progress === null || phase === "installing"
                ? "h-full w-1/3 animate-pulse rounded-full bg-accent-primary"
                : "h-full rounded-full bg-accent-primary transition-[width] duration-200"
            }
            style={progress !== null && phase !== "installing" ? { width: `${progress}%` } : undefined}
          />
        </div>
      ) : (
        notes && (
          <div className="mt-3 border-t border-border-subtle pt-3">
            <ReleaseNotes notes={notes} />
          </div>
        )
      )}

      {phase !== "installing" && (
        <div className="mt-4 flex justify-end gap-2">
          {phase === "downloading" ? (
            <Button variant="ghost" size="sm" onClick={cancel}>
              {t("buttons.cancel")}
            </Button>
          ) : (
            <>
              <Button variant="ghost" size="sm" onClick={dismiss}>
                {t("update.later")}
              </Button>
              <Button size="sm" onClick={() => void install()}>
                {t(phase === "error" ? "buttons.retry" : "update.install")}
              </Button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
