import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { FileUp, Mail, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ConfirmModal } from "@/components/ui/ConfirmModal";
import { useDeleteEpicTotals, useEpicTotals, useSaveEpicReport } from "@/hooks/usePastMatches";
import { getErrorMessage, type EpicTotals as Totals } from "@/lib/api";
import { formatNumber } from "@/lib/utils";
import { useUIStore } from "@/stores/uiStore";
import { Metric } from "./CareerOverview";

const REQUEST = `mailto:privacy@support.epicgames.com?subject=${encodeURIComponent(
  "Data access request - Rocket League",
)}&body=${encodeURIComponent(
  "Hello,\n\nI am requesting a copy of all the personal and game data you hold about my account, including my Rocket League data. My Epic Games account is registered to this email address.\n\nThank you.",
)}`;

/** Totals of the account since it was created, from the report Epic sends. */
export function EpicTotals() {
  const { t } = useTranslation("pastMatches");
  const { data: totals, isSuccess } = useEpicTotals();
  if (!isSuccess) return null;

  return (
    <section className="mt-8 border-t border-border-subtle pt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-medium text-text-primary">{t("epic.title")}</h3>
        <div className="flex gap-2">
          {!totals && (
            <Button
              variant="secondary"
              size="sm"
              leftIcon={Mail}
              onClick={() => void openUrl(REQUEST)}
            >
              {t("epic.ask")}
            </Button>
          )}
          <ReportFile />
          {totals && <Forget />}
        </div>
      </div>
      {totals ? (
        <Figures totals={totals} />
      ) : (
        <p className="mt-1 max-w-2xl text-[13px] text-text-secondary">{t("epic.hint")}</p>
      )}
    </section>
  );
}

function Figures({ totals }: { totals: Totals }) {
  const { t, i18n } = useTranslation("pastMatches");
  const day = (date: string) =>
    new Date(`${date}T00:00`).toLocaleDateString(i18n.language, { dateStyle: "long" });

  const modes = [
    { label: t("playlists.doubles"), matches: totals.doubles ?? 0 },
    { label: t("playlists.standard"), matches: totals.standard ?? 0 },
    { label: t("playlists.duel"), matches: totals.duel ?? 0 },
    { label: t("playlists.soloStandard"), matches: totals.soloStandard ?? 0 },
  ];
  const ranked = totals.ranked ?? 0;
  const named = modes.reduce((sum, mode) => sum + mode.matches, 0);
  modes.push({ label: t("epic.others"), matches: Math.max(0, ranked - named) });
  const most = Math.max(...modes.map((mode) => mode.matches));

  const facts = [
    { label: t("epic.passes"), value: totals.premiumPasses },
    { label: t("epic.crates"), value: totals.cratesOpened },
    { label: t("epic.trades"), value: totals.trades },
  ];

  return (
    <>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric
          label={t("epic.matches")}
          value={totals.matches}
          hint={t("epic.since", { date: day(totals.firstMatch) })}
        />
        {!!totals.daysPlayed && (
          <Metric
            label={t("epic.days")}
            value={totals.daysPlayed}
            hint={t("epic.perDay", {
              count: Math.round(totals.matches / totals.daysPlayed),
            })}
          />
        )}
        {totals.ranked !== null && (
          <Metric
            label={t("epic.ranked")}
            value={totals.ranked}
            hint={
              totals.matches > 0
                ? t("epic.share", { percent: Math.round((ranked / totals.matches) * 100) })
                : undefined
            }
          />
        )}
        {totals.items !== null && (
          <Metric
            label={t("epic.items")}
            value={totals.items}
            hint={
              totals.itemsEver !== null
                ? t("epic.itemsEver", { total: formatNumber(totals.itemsEver) })
                : undefined
            }
          />
        )}
      </div>

      <div className="mt-3 grid gap-x-8 gap-y-5 rounded-lg border border-border-subtle bg-bg-surface p-4 lg:grid-cols-[1fr_auto]">
        {most > 0 && (
          <div>
            <h4 className="text-[13px] text-text-secondary">{t("epic.byMode")}</h4>
            <ul className="mt-3 flex flex-col gap-2.5">
              {modes
                .filter((mode) => mode.matches > 0)
                .map((mode) => (
                  <li key={mode.label} className="flex items-center gap-3 text-[13px]">
                    <span className="w-24 shrink-0 text-text-secondary">{mode.label}</span>
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-bg-secondary">
                      <div
                        className="h-full rounded-full bg-accent-primary"
                        style={{ width: `${(mode.matches / most) * 100}%` }}
                      />
                    </div>
                    <span className="numeral w-14 shrink-0 text-right text-text-primary">
                      {formatNumber(mode.matches)}
                    </span>
                  </li>
                ))}
            </ul>
          </div>
        )}
        <dl className="flex flex-wrap content-start gap-x-8 gap-y-3 text-[13px] lg:flex-col">
          {facts.map(
            ({ label, value }) =>
              value !== null && (
                <div key={label}>
                  <dt className="text-text-secondary">{label}</dt>
                  <dd className="numeral mt-0.5 text-text-primary">{formatNumber(value)}</dd>
                </div>
              ),
          )}
        </dl>
      </div>

      <p className="mt-3 text-xs text-text-tertiary">
        {t("epic.source", { date: day(totals.updated ?? totals.lastMatch ?? totals.firstMatch) })}
      </p>
    </>
  );
}

function ReportFile() {
  const { t } = useTranslation("pastMatches");
  const input = useRef<HTMLInputElement>(null);
  const addToast = useUIStore((state) => state.addToast);
  const { mutate, isPending } = useSaveEpicReport();

  const save = (file: File) =>
    mutate(file, {
      onSuccess: () => addToast({ type: "success", title: t("epic.saved") }),
      onError: (error) => {
        const message = getErrorMessage(error);
        addToast(
          message.includes("notAReport")
            ? { type: "error", title: t("epic.notAReport"), message: t("epic.notAReportHint") }
            : { type: "error", title: t("failed"), message },
        );
      },
    });

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        leftIcon={FileUp}
        isLoading={isPending}
        onClick={() => input.current?.click()}
      >
        {t("epic.choose")}
      </Button>
      <input
        ref={input}
        type="file"
        accept=".pdf,application/pdf"
        aria-label={t("epic.choose")}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) save(file);
        }}
      />
    </>
  );
}

function Forget() {
  const { t } = useTranslation(["pastMatches", "common"]);
  const [asking, setAsking] = useState(false);
  const { mutate, isPending } = useDeleteEpicTotals();
  return (
    <>
      <Button
        variant="icon"
        size="sm"
        leftIcon={Trash2}
        aria-label={t("pastMatches:epic.forget")}
        title={t("pastMatches:epic.forget")}
        onClick={() => setAsking(true)}
      />
      <ConfirmModal
        isOpen={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => mutate(undefined, { onSuccess: () => setAsking(false) })}
        variant="danger"
        isPending={isPending}
        title={t("pastMatches:epic.forgetTitle")}
        description={t("pastMatches:epic.forgetDescription")}
        confirmLabel={t("pastMatches:epic.forget")}
        cancelLabel={t("common:buttons.cancel")}
      />
    </>
  );
}
