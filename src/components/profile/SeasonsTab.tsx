import { Fragment, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ChevronRight, ExternalLink, FileUp, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ConfirmModal } from "@/components/ui/ConfirmModal";
import { RankInsignia } from "@/components/ui/RankInsignia";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Skeleton } from "@/components/ui/Skeleton";
import {
  useDeleteSeasonHistory,
  useSaveSeasonHistory,
  useSeasonHistories,
} from "@/hooks/usePastMatches";
import { useSettings } from "@/hooks/useSettings";
import type { SeasonHistory } from "@/lib/api";
import {
  inSeason,
  parseRank,
  readRlstatsPage,
  type CareerTotals,
  type SeasonPlaylist,
  type SeasonRank,
} from "@/lib/rlstatsPage";
import { cn, formatNumber } from "@/lib/utils";
import { useUIStore } from "@/stores/uiStore";
import { SeasonsChart } from "./SeasonsChart";
import { useSeasonLabel } from "./useSeasonLabel";

const MAIN: SeasonPlaylist[] = ["duel", "doubles", "standard"];

/** Address of the player's own profile, or of the site when it is not known. */
function profilePage(primaryId: string | null | undefined): string {
  const [platform, id] = (primaryId ?? "").split("|");
  return platform && id && id !== "0" && platform !== "Unknown"
    ? `https://rlstats.net/profile/${platform}/${encodeURIComponent(id)}`
    : "https://rlstats.net";
}

/** Rank of every season the player had, read from a page they saved. */
export function SeasonsTab() {
  const { t } = useTranslation(["pastMatches", "common"]);
  const { data: histories, isLoading } = useSeasonHistories();
  const [account, setAccount] = useState<string | null>(null);

  if (isLoading || !histories) return <Skeleton className="h-64 w-full" />;
  const shown = histories.find((history) => history.account === account) ?? histories[0];
  if (!shown) return <HowTo onSaved={setAccount} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {histories.length > 1 ? (
          <SegmentedControl
            aria-label={t("pastMatches:seasons.account")}
            value={shown.account}
            onChange={setAccount}
            options={histories.map((history) => ({
              value: history.account,
              label: accountName(history),
            }))}
          />
        ) : (
          <p className="text-sm text-text-secondary">{accountName(shown)}</p>
        )}
        <div className="flex gap-2">
          <OpenProfile />
          <PageFile variant="secondary" onSaved={setAccount} />
          <Forget history={shown} />
        </div>
      </div>
      <SeasonsChart history={shown} />
      <SeasonsTable history={shown} />
      <p className="text-xs text-text-tertiary">{t("pastMatches:seasons.source")}</p>
    </div>
  );
}

const accountName = ({ account, seasons }: SeasonHistory) =>
  `${seasons[0]?.data.player || account.split("|")[1]} · ${account.split("|")[0]}`;

function HowTo({ onSaved }: { onSaved: (account: string) => void }) {
  const { t } = useTranslation("pastMatches");
  return (
    <section className="mx-auto max-w-xl rounded-lg border border-border-subtle bg-bg-surface p-6">
      <h3 className="text-base font-semibold text-text-primary">{t("seasons.empty.title")}</h3>
      <p className="mt-1 text-sm text-text-secondary">{t("seasons.empty.description")}</p>
      <ol className="mt-5 list-decimal space-y-4 pl-5 text-sm text-text-primary marker:text-text-muted">
        <li>
          <p className="mb-2">{t("seasons.empty.open")}</p>
          <OpenProfile />
        </li>
        <li>{t("seasons.empty.save")}</li>
        <li>
          <p className="mb-2">{t("seasons.empty.choose")}</p>
          <PageFile variant="primary" onSaved={onSaved} />
        </li>
      </ol>
    </section>
  );
}

function OpenProfile() {
  const { t } = useTranslation("pastMatches");
  const { data: settings } = useSettings();
  return (
    <Button
      variant="secondary"
      size="sm"
      rightIcon={ExternalLink}
      onClick={() => void openUrl(profilePage(settings?.localPrimaryId))}
    >
      {t("seasons.openProfile")}
    </Button>
  );
}

function PageFile({
  variant,
  onSaved,
}: {
  variant: "primary" | "secondary";
  onSaved: (account: string) => void;
}) {
  const { t } = useTranslation("pastMatches");
  const input = useRef<HTMLInputElement>(null);
  const addToast = useUIStore((state) => state.addToast);
  const { mutateAsync, isPending } = useSaveSeasonHistory();

  const read = async (file: File) => {
    try {
      const history = readRlstatsPage(await file.text());
      if (!history) {
        addToast({
          type: "error",
          title: t("seasons.notAProfile"),
          message: t("seasons.notAProfileHint"),
        });
        return;
      }
      await mutateAsync(history);
      onSaved(history.account);
      addToast({
        type: "success",
        title: t("seasons.saved", { count: history.seasons.length }),
      });
    } catch (error) {
      addToast({
        type: "error",
        title: t("failed"),
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <>
      <Button
        variant={variant}
        size="sm"
        leftIcon={FileUp}
        isLoading={isPending}
        onClick={() => input.current?.click()}
      >
        {t("seasons.chooseFile")}
      </Button>
      <input
        ref={input}
        type="file"
        accept=".html,.htm"
        aria-label={t("seasons.chooseFile")}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void read(file);
        }}
      />
    </>
  );
}

function Forget({ history }: { history: SeasonHistory }) {
  const { t } = useTranslation(["pastMatches", "common"]);
  const [asking, setAsking] = useState(false);
  const { mutate, isPending } = useDeleteSeasonHistory();
  return (
    <>
      <Button
        variant="icon"
        size="sm"
        leftIcon={Trash2}
        aria-label={t("pastMatches:seasons.forget")}
        title={t("pastMatches:seasons.forget")}
        onClick={() => setAsking(true)}
      />
      <ConfirmModal
        isOpen={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => mutate(history.account, { onSuccess: () => setAsking(false) })}
        variant="danger"
        isPending={isPending}
        title={t("pastMatches:seasons.forgetTitle", { account: accountName(history) })}
        description={t("pastMatches:seasons.forgetDescription")}
        confirmLabel={t("pastMatches:seasons.forget")}
        cancelLabel={t("common:buttons.cancel")}
      />
    </>
  );
}

function SeasonsTable({ history: { seasons } }: { history: SeasonHistory }) {
  const { t } = useTranslation("pastMatches");
  const label = useSeasonLabel();
  const [open, setOpen] = useState<number | null>(null);
  const head = "px-3 py-2 text-left text-xs font-medium text-text-tertiary";

  return (
    <div className="overflow-x-auto rounded-lg border border-border-subtle bg-bg-surface">
      <table className="w-full text-sm">
        <thead className="border-b border-border-subtle">
          <tr>
            <th className={head}>{t("seasons.season")}</th>
            {MAIN.map((playlist) => (
              <th key={playlist} className={head}>
                {t(`playlists.${playlist}`)}
              </th>
            ))}
            <th className={cn(head, "text-right")}>{t("seasons.matches")}</th>
            <th className={cn(head, "text-right")}>{t("stats.wins")}</th>
            <th className={cn(head, "text-right")}>{t("stats.goals")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border-subtle">
          {seasons.map(({ season, data }) => {
            const done = inSeason(seasons, season);
            const isOpen = open === season;
            const toggle = () => setOpen(isOpen ? null : season);
            return (
              <Fragment key={season}>
                <tr onClick={toggle} className="cursor-pointer hover:bg-surface-hover">
                  <td className="whitespace-nowrap px-3 py-2">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      className="flex items-center gap-2 font-medium text-text-primary"
                    >
                      <ChevronRight
                        size={14}
                        className={cn("text-text-muted transition-transform", isOpen && "rotate-90")}
                      />
                      {label(season)}
                    </button>
                  </td>
                  {MAIN.map((playlist) => (
                    <td key={playlist} className="px-3 py-2">
                      <Rank rank={data.ranks.find((rank) => rank.playlist === playlist)} />
                    </td>
                  ))}
                  <Figure value={data.ranks.reduce((sum, rank) => sum + rank.matches, 0)} />
                  <Figure value={done?.wins} />
                  <Figure value={done?.goals} />
                </tr>
                {isOpen && (
                  <tr className="bg-bg-base">
                    <td colSpan={7} className="px-4 py-4">
                      <SeasonDetail data={data} done={done} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Figure({ value }: { value: number | undefined }) {
  return (
    <td className="px-3 py-2 text-right tabular-nums text-text-secondary">
      {value === undefined ? "—" : formatNumber(value)}
    </td>
  );
}

function Rank({ rank }: { rank: SeasonRank | undefined }) {
  if (!rank) return <span className="text-text-muted">—</span>;
  return (
    <span className="flex items-center gap-2">
      <RankInsignia rank={parseRank(rank.rank)} size={24} />
      <span className="tabular-nums text-text-primary">{formatNumber(rank.mmr)}</span>
    </span>
  );
}

function SeasonDetail({
  data,
  done,
}: {
  data: SeasonHistory["seasons"][number]["data"];
  done: CareerTotals | null;
}) {
  const { t } = useTranslation("pastMatches");
  const rankName = (rank: SeasonRank) =>
    rank.rank === "Unranked"
      ? t("seasons.unranked")
      : rank.division
        ? `${rank.rank} · Div. ${rank.division}`
        : rank.rank;

  return (
    <div className="space-y-4">
      <ul className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        {data.ranks.map((rank) => (
          <li key={rank.playlist} className="flex items-center gap-3">
            <RankInsignia rank={parseRank(rank.rank)} size={36} />
            <div className="min-w-0 text-[13px]">
              <p className="text-text-primary">{t(`playlists.${rank.playlist}`)}</p>
              <p className="text-text-muted">
                {rankName(rank)} · {formatNumber(rank.mmr)}
              </p>
              <p className="text-text-muted">{t("seasons.played", { count: rank.matches })}</p>
            </div>
          </li>
        ))}
      </ul>
      <dl className="flex flex-wrap gap-x-6 gap-y-2 border-t border-border-subtle pt-3 text-[13px]">
        {done &&
          (Object.keys(done) as (keyof CareerTotals)[]).map((key) => (
            <Fact key={key} label={t(`stats.${key}`)} value={formatNumber(done[key])} />
          ))}
        {data.casualMmr && (
          <Fact label={t("seasons.casual")} value={formatNumber(data.casualMmr)} />
        )}
        {data.reward && <Fact label={t("seasons.reward")} value={data.reward} />}
      </dl>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-text-muted">{label}</dt>
      <dd className="font-medium tabular-nums text-text-primary">{value}</dd>
    </div>
  );
}
