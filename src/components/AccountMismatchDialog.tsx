import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { openNewProfile, openProfile, useAccountMismatch } from "@/hooks/useAccountMismatch";
import { linkPlayerIdentity } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAccountMismatchStore, type MismatchInfo } from "@/stores/accountMismatchStore";
import { useRecapStore } from "@/stores/recapStore";

/**
 * Asks what to do when the account in use is not the active profile's. It
 * waits its turn: two dialogs at once leave the first one deaf to clicks.
 */
export function AccountMismatchDialog({ canOpen }: { canOpen: boolean }) {
  useAccountMismatch();
  const mismatch = useAccountMismatchStore((state) => state.mismatch);
  const recapPlaying = useRecapStore((state) => state.playing !== null);

  if (!mismatch || !canOpen || recapPlaying) return null;
  return <MismatchModal key={mismatch.detectedPrimaryId} mismatch={mismatch} />;
}

function MismatchModal({ mismatch }: { mismatch: MismatchInfo }) {
  const { t } = useTranslation("profiles");
  const queryClient = useQueryClient();
  const dismiss = useAccountMismatchStore((state) => state.dismiss);
  const [linking, setLinking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const names = { account: mismatch.detectedPlayerName, profile: mismatch.currentProfileName };
  const { matchedProfileId } = mismatch;

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (!busy) dismiss();
  };

  const alert = error && (
    <p role="alert" className="text-[13px] text-accent-danger">
      {t("accountMismatch.failed", { reason: error })}
    </p>
  );

  if (linking) {
    return (
      <LinkModal
        names={names}
        busy={busy}
        alert={alert}
        onBack={() => {
          setError("");
          setLinking(false);
        }}
        onClose={close}
        onConfirm={() =>
          void run(async () => {
            await linkPlayerIdentity(mismatch.detectedPrimaryId, mismatch.detectedPlayerName);
            dismiss();
            // Every statistic counts one more account now.
            await queryClient.invalidateQueries();
          })
        }
      />
    );
  }

  return (
    <Modal isOpen onClose={close} title={t("accountMismatch.title")} size="md">
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-text-secondary">
          <Trans
            t={t}
            i18nKey={`accountMismatch.seen.${mismatch.source}`}
            values={names}
            components={{ bold: <strong className="font-semibold text-text-primary" /> }}
          />
        </p>
        <div className="space-y-2">
          {matchedProfileId ? (
            <Choice
              main
              title={t("accountMismatch.switch.title", { target: mismatch.matchedProfileName })}
              effect={t("accountMismatch.switch.effect", names)}
              disabled={busy}
              onClick={() => void run(() => openProfile(matchedProfileId))}
            />
          ) : (
            <Choice
              main
              title={t("accountMismatch.create.title", names)}
              effect={t("accountMismatch.create.effect", names)}
              disabled={busy}
              onClick={() =>
                void run(() =>
                  openNewProfile(mismatch.detectedPrimaryId, mismatch.detectedPlayerName),
                )
              }
            />
          )}
          {!mismatch.matchedProfileIsExactPrimaryId && (
            <Choice
              title={t("accountMismatch.link.title", names)}
              effect={t("accountMismatch.link.effect", names)}
              disabled={busy}
              onClick={() => {
                setError("");
                setLinking(true);
              }}
            />
          )}
          <Choice
            title={t("accountMismatch.stay.title", names)}
            effect={t("accountMismatch.stay.effect", names)}
            disabled={busy}
            onClick={dismiss}
          />
        </div>
        {alert}
      </div>
    </Modal>
  );
}

/** One answer: what it does on top, what happens afterwards below. */
function Choice({
  title,
  effect,
  main = false,
  disabled,
  onClick,
}: {
  title: string;
  effect: string;
  main?: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "block w-full rounded-md border px-4 py-3 text-left transition-colors disabled:opacity-50",
        main
          ? "border-accent-primary bg-accent-primary-subtle hover:border-accent-primary-hover"
          : "border-border-default bg-bg-surface hover:border-border-highlight hover:bg-surface-hover",
      )}
    >
      <span className="block text-sm font-semibold text-text-primary">{title}</span>
      <span className="mt-1 block text-[13px] leading-relaxed text-text-secondary">{effect}</span>
    </button>
  );
}

/** Joining accounts mixes two histories for good, so the word is typed out. */
function LinkModal({
  names,
  busy,
  alert,
  onBack,
  onClose,
  onConfirm,
}: {
  names: { account: string; profile: string };
  busy: boolean;
  alert: React.ReactNode;
  onBack: () => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("profiles");
  const [typed, setTyped] = useState("");
  const word = t("accountMismatch.confirm.word");
  const ready = typed.trim().toLowerCase() === word.toLowerCase() && !busy;

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t("accountMismatch.confirm.title", names)}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onBack} disabled={busy}>
            {t("accountMismatch.confirm.back")}
          </Button>
          <Button variant="danger" onClick={onConfirm} disabled={!ready} isLoading={busy}>
            {t("accountMismatch.confirm.action")}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) onConfirm();
        }}
      >
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-text-secondary">
          <li>{t("accountMismatch.confirm.counts", names)}</li>
          <li>{t("accountMismatch.confirm.recount", names)}</li>
          <li className="font-medium text-text-primary">{t("accountMismatch.confirm.forever", names)}</li>
        </ul>
        <div>
          <label htmlFor="link-confirm" className="mb-1.5 block text-[13px] text-text-secondary">
            {t("accountMismatch.confirm.type", { word })}
          </label>
          <input
            id="link-confirm"
            // Otherwise the dialog focuses its close button, and Enter closes it.
            autoFocus
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="h-9 w-full rounded-md border border-border-default bg-bg-base px-3 text-sm text-text-primary outline-none focus:border-accent-primary"
          />
        </div>
        {alert}
      </form>
    </Modal>
  );
}
