import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, History } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ConfirmModal } from "@/components/ui/ConfirmModal";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { useHistoryImport } from "@/hooks/usePastMatches";
import { useSettings, useUpdateSettings } from "@/hooks/useSettings";
import {
  forgetBallchasingKey,
  getErrorMessage,
  importBallchasing,
  importReplays,
  removeImportedMatches,
  stopHistoryImport,
  type ImportProgress,
} from "@/lib/api";
import { cn, formatDate, formatNumber } from "@/lib/utils";
import { useUIStore } from "@/stores/uiStore";
import { Disclosure, fieldClass, SettingRow, SettingsGroup } from "./form";

const KEY_PAGE = "https://ballchasing.com/upload";
const KNOWN_ERRORS = ["invalidKey", "folderNotFound", "importRunning"];

/** Brings to the history the matches played before the app was there. */
export function PastMatches() {
  const { t } = useTranslation(["pastMatches", "common"]);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const addToast = useUIStore((state) => state.addToast);
  const { data: status } = useHistoryImport();
  const [key, setKey] = useState("");
  const [folder, setFolder] = useState("");
  const [removing, setRemoving] = useState(false);
  const [isPending, setIsPending] = useState(false);

  if (!status) return null;
  const { progress, totals, hasBallchasingKey, replays } = status;
  const busy = progress.running || isPending;

  const run = async (action: () => Promise<unknown>) => {
    setIsPending(true);
    try {
      await action();
    } catch (error) {
      const reason = getErrorMessage(error);
      addToast({
        type: "error",
        title: t("pastMatches:failed"),
        message: KNOWN_ERRORS.includes(reason) ? t(`pastMatches:errors.${reason}`) : reason,
      });
    } finally {
      setIsPending(false);
      void queryClient.invalidateQueries({ queryKey: ["history-import"] });
    }
  };

  const remove = () =>
    run(async () => {
      const count = await removeImportedMatches();
      setRemoving(false);
      addToast({ type: "success", title: t("pastMatches:remove.done", { count }) });
      await queryClient.invalidateQueries();
    });

  return (
    <SettingsGroup title={t("pastMatches:title")} description={t("pastMatches:intro")}>
      <SettingRow
        name="pastReplays"
        hint={
          <>
            {t("pastMatches:replays.hint")}{" "}
            {replays > 0
              ? t("pastMatches:replays.found", { count: replays })
              : t("pastMatches:replays.none")}
          </>
        }
      >
        <Button
          variant="secondary"
          disabled={busy || replays === 0}
          onClick={() => void run(() => importReplays())}
        >
          {t("pastMatches:bring")}
        </Button>
      </SettingRow>

      <Disclosure title={t("pastMatches:folder.title")} hint={t("pastMatches:folder.hint")}>
        <form
          className="flex gap-2 px-4 py-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => importReplays(folder.trim()));
          }}
        >
          <input
            value={folder}
            onChange={(event) => setFolder(event.target.value)}
            placeholder="D:\Replays"
            spellCheck={false}
            aria-label={t("pastMatches:folder.title")}
            className={cn(fieldClass, "min-w-0 flex-1")}
          />
          <Button type="submit" variant="secondary" disabled={busy || !folder.trim()}>
            {t("pastMatches:bring")}
          </Button>
        </form>
      </Disclosure>

      <SettingRow name="pastBallchasing" stacked hint={t("pastMatches:ballchasing.hint")}>
        {hasBallchasingKey ? (
          <div className="flex gap-2">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void run(() => importBallchasing())}
            >
              {t("pastMatches:bring")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void run(forgetBallchasingKey)}>
              {t("pastMatches:ballchasing.forget")}
            </Button>
          </div>
        ) : (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                await importBallchasing(key.trim());
                setKey("");
              });
            }}
          >
            <input
              type="password"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              autoComplete="off"
              placeholder={t("pastMatches:ballchasing.key")}
              aria-label={t("pastMatches:ballchasing.key")}
              className={cn(fieldClass, "min-w-0 flex-1")}
            />
            <Button type="submit" variant="secondary" disabled={busy || !key.trim()}>
              {t("pastMatches:bring")}
            </Button>
            <Button
              variant="ghost"
              type="button"
              rightIcon={ExternalLink}
              onClick={() => void openUrl(KEY_PAGE)}
            >
              {t("pastMatches:ballchasing.getKey")}
            </Button>
          </form>
        )}
      </SettingRow>

      <SettingRow name="pastSeasons" hint={t("pastMatches:seasons.hint")}>
        <Button
          variant="secondary"
          leftIcon={History}
          onClick={() => navigate("/profile?tab=seasons")}
        >
          {t("pastMatches:seasons.open")}
        </Button>
      </SettingRow>

      {progress.source && <Progress progress={progress} />}

      {totals.added + totals.linked > 0 && !progress.running && (
        <div className="flex items-center justify-between gap-6 px-4 py-3.5">
          <p className="text-[13px] text-text-muted">
            {t("pastMatches:totals.added", { count: totals.added })}
            {totals.oldest && totals.newest && (
              <>
                {" "}
                {t("pastMatches:totals.range", {
                  from: formatDate(totals.oldest),
                  to: formatDate(totals.newest),
                })}
              </>
            )}
            {totals.linked > 0 && <> {t("pastMatches:totals.linked", { count: totals.linked })}</>}
          </p>
          {totals.added > 0 && (
            <Button variant="ghost" disabled={busy} onClick={() => setRemoving(true)}>
              {t("pastMatches:remove.button")}
            </Button>
          )}
        </div>
      )}

      <ConfirmModal
        isOpen={removing}
        onClose={() => setRemoving(false)}
        onConfirm={() => void remove()}
        variant="danger"
        isPending={isPending}
        title={t("pastMatches:remove.title", { count: totals.added })}
        description={t("pastMatches:remove.description")}
        confirmLabel={t("pastMatches:remove.button")}
        cancelLabel={t("common:buttons.cancel")}
      />
    </SettingsGroup>
  );
}

function Progress({ progress }: { progress: ImportProgress }) {
  const { t, i18n } = useTranslation("pastMatches");
  const { running, total, done, error, waitingUntil, otherAccounts } = progress;
  const counts = (["added", "linked", "notMine", "unusable"] as const).filter(
    (name) => progress[name] > 0,
  );

  return (
    <div className="space-y-3 px-4 py-3.5">
      <div className="flex items-center justify-between gap-6">
        <p role="status" className="text-sm font-medium text-text-primary">
          {error
            ? t("progress.stopped")
            : !running
              ? t(total === 0 ? "progress.nothing" : done < total ? "progress.paused" : "progress.done")
              : total === 0
                ? t("progress.looking")
                : t("progress.reading", { done: formatNumber(done), total: formatNumber(total) })}
        </p>
        {running && (
          <Button variant="secondary" size="sm" onClick={() => void stopHistoryImport()}>
            {t("progress.stop")}
          </Button>
        )}
      </div>
      {running && total > 0 && (
        <ProgressBar value={done} max={total} size="sm" aria-label={t("title")} />
      )}
      {error && (
        <p role="alert" className="text-[13px] text-accent-danger">
          {t(`errors.${error}`)}
        </p>
      )}
      {waitingUntil && (
        <p className="text-[13px] text-text-muted">
          {t("progress.waiting", {
            time: new Date(waitingUntil).toLocaleTimeString(i18n.language, {
              hour: "2-digit",
              minute: "2-digit",
            }),
          })}
        </p>
      )}
      {counts.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-text-muted">
          {counts.map((name) => (
            <li key={name}>{t(`counts.${name}`, { count: progress[name] })}</li>
          ))}
        </ul>
      )}
      {!running && otherAccounts.length > 0 && <OtherAccounts accounts={otherAccounts} />}
    </div>
  );
}

/** Accounts that may be the player's too, like the one they had on Steam. */
function OtherAccounts({ accounts }: { accounts: ImportProgress["otherAccounts"] }) {
  const { t } = useTranslation("pastMatches");
  const { data: settings } = useSettings();
  const { mutate, isPending } = useUpdateSettings();
  if (!settings) return null;
  const mine = [settings.localPrimaryId, ...(settings.linkedPlayerIds ?? [])];

  return (
    <div className="rounded-md border border-border-subtle bg-bg-base">
      <p className="px-3 pt-2.5 text-[13px] text-text-secondary">{t("accounts.question")}</p>
      <ul className="divide-y divide-border-subtle">
        {accounts.map(({ primaryId, name, matches }) => (
          <li key={primaryId} className="flex items-center justify-between gap-4 px-3 py-2">
            <span className="min-w-0 truncate text-sm text-text-primary">
              {name}{" "}
              <span className="text-[13px] text-text-muted">
                · {primaryId.split("|")[0]}
                {matches > 0 && ` · ${t("accounts.matches", { count: matches })}`}
              </span>
            </span>
            {mine.includes(primaryId) ? (
              <span className="text-[13px] text-text-muted">{t("accounts.linked")}</span>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                disabled={isPending}
                onClick={() =>
                  mutate({ linkedPlayerIds: [...(settings.linkedPlayerIds ?? []), primaryId] })
                }
              >
                {t("accounts.mine")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
