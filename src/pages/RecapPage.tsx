import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Film, Play, RotateCcw, Share2 } from "lucide-react";
import coverUrl from "@/assets/recap/cover.webp";
import { PageContainer } from "@/components/layout/PageContainer";
import { SeasonEmblem } from "@/components/seasons/SeasonEmblem";
import { ShareModal } from "@/components/share/ShareModal";
import { EmptyState } from "@/components/ui/EmptyState";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Skeleton } from "@/components/ui/Skeleton";
import { useYearRecaps } from "@/hooks/useYearRecaps";
import type { YearRecap, YearRecapEntry } from "@/lib/api";
import { cn } from "@/lib/utils";
import { coverOf } from "@/recap/look";
import {
  arenaStats,
  calendarDays,
  isOpen,
  isReady,
  mainMmr,
  MIN_MATCHES,
  percent,
  playStyle,
  seasonShares,
} from "@/recap/story";
import { useRecapFormat } from "@/recap/useRecapFormat";
import { useYearCard } from "@/recap/useYearCard";
import { useRecapStore } from "@/stores/recapStore";
import "@/recap/recap.css";

export function RecapPage() {
  const { t } = useTranslation("recap");
  const { data, isLoading, isError, refetch } = useYearRecaps();
  const [chosen, setChosen] = useState<number | null>(null);

  if (isLoading) {
    return (
      <PageContainer>
        <Skeleton className="h-[340px] rounded-2xl" />
        <Skeleton className="mt-5 h-48 rounded-xl" />
      </PageContainer>
    );
  }
  if (isError) {
    return (
      <PageContainer>
        <EmptyState icon={Film} title={t("page.error")} actionLabel={t("page.retry")} onAction={() => void refetch()} />
      </PageContainer>
    );
  }
  if (!data || data.length === 0) {
    return (
      <PageContainer>
        <EmptyState icon={Film} title={t("page.empty")} description={t("page.emptyText")} />
      </PageContainer>
    );
  }

  const entry = data.find(({ recap }) => recap.year === chosen) ?? data[0];
  return (
    <PageContainer>
      {data.length > 1 && <Years entries={data} value={entry.recap.year} onChange={setChosen} />}
      <Cover key={entry.recap.year} entry={entry} />
      {isReady(entry.recap) && <Year key={`${entry.recap.year}-detail`} recap={entry.recap} />}
      <p className="mt-6 text-[13px] text-text-tertiary">{t("page.local")}</p>
    </PageContainer>
  );
}

function Years({
  entries,
  value,
  onChange,
}: {
  entries: YearRecapEntry[];
  value: number;
  onChange: (year: number) => void;
}) {
  return (
    <div role="group" aria-label={useTranslation("recap").t("page.years")} className="mb-4 flex flex-wrap gap-2">
      {entries.map(({ recap }) => {
        const active = recap.year === value;
        return (
          <button
            key={recap.year}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(recap.year)}
            className={cn(
              "rc-big h-11 rounded-lg px-4 text-xl tabular-nums tracking-tight transition-colors",
              active ? "text-white" : "bg-bg-elevated text-text-secondary hover:text-text-primary",
            )}
            style={active ? { background: coverOf(recap.year) } : undefined}
          >
            {recap.year}
          </button>
        );
      })}
    </div>
  );
}

function Cover({ entry: { recap, seen } }: { entry: YearRecapEntry }) {
  const { t } = useTranslation("recap");
  const play = useRecapStore((state) => state.play);
  const [sharing, setSharing] = useState(false);
  const card = useYearCard(recap);
  const ready = isReady(recap);
  const hours = Math.round(recap.playSeconds / 3600);

  return (
    <section
      className="group relative flex min-h-[360px] flex-col justify-between overflow-hidden rounded-2xl p-8 text-white"
      style={{ "--cover": coverOf(recap.year), background: "var(--cover)" } as React.CSSProperties}
      aria-label={t("player.label", { year: recap.year })}
    >
      <img
        src={coverUrl}
        alt=""
        className="pointer-events-none absolute bottom-0 right-0 h-[112%] max-w-[72%] object-contain object-right transition-transform duration-500 ease-out group-hover:-translate-y-2 group-hover:translate-x-2 motion-reduce:transform-none"
      />
      <div className="relative">
        <h2 className="rc-big text-[clamp(52px,7.4vw,104px)] text-white">{t("kickoff.title", { year: recap.year })}</h2>
        <p className="mt-4 text-[15px] font-medium">
          {t("page.matches", { count: recap.matches })}, {t("page.hours", { count: hours })},{" "}
          {t("page.winRate", { rate: percent(recap.wins, recap.matches) })}
        </p>
        {isOpen(recap) && ready && <p className="mt-1 max-w-[34ch] text-sm text-white/80">{t("page.currentText")}</p>}
      </div>
      {ready ? (
        <div className="relative mt-10 flex flex-wrap gap-2.5">
          <button
            type="button"
            onClick={() => play(recap)}
            className="inline-flex h-12 items-center gap-2.5 rounded-full bg-white px-6 text-[15px] font-bold text-[#0b1033] transition-transform hover:scale-[1.03] active:scale-[0.98]"
          >
            {seen ? <RotateCcw size={18} aria-hidden="true" /> : <Play size={18} fill="currentColor" aria-hidden="true" />}
            {t(seen ? "page.replay" : "page.play")}
          </button>
          <button
            type="button"
            onClick={() => setSharing(true)}
            className="inline-flex h-12 items-center gap-2.5 rounded-full bg-[color-mix(in_srgb,#000_30%,var(--cover))] px-5 text-[15px] font-semibold transition-colors hover:bg-[color-mix(in_srgb,#000_45%,var(--cover))]"
          >
            <Share2 size={17} aria-hidden="true" />
            {t("page.share")}
          </button>
        </div>
      ) : (
        <div className="relative mt-10 max-w-xs">
          <p className="mb-3 text-[15px] font-semibold">
            {t("page.notReadyText", { count: MIN_MATCHES - recap.matches, year: recap.year })}
          </p>
          <ProgressBar value={(recap.matches / MIN_MATCHES) * 100} />
        </div>
      )}
      <ShareModal isOpen={sharing} onClose={() => setSharing(false)} card={sharing ? card : null} />
    </section>
  );
}

function Year({ recap }: { recap: YearRecap }) {
  const { t } = useTranslation(["recap", "common", "history"]);
  const format = useRecapFormat();
  const seasons = useMemo(() => seasonShares(recap), [recap]);
  const arena = useMemo(() => arenaStats(recap)[0], [recap]);
  const mmr = mainMmr(recap);
  const streak = recap.bestStreak;

  const numbers: [string, number][] = [
    [t("recap:final.goals"), recap.goals],
    [t("recap:style.assists"), recap.assists],
    [t("recap:final.saves"), recap.saves],
    [t("recap:style.demos"), recap.demos],
    [t("recap:final.mvps"), recap.mvps],
  ];
  const facts: { value: string; label: string; detail?: string }[] = [
    { value: t(`recap:style.kinds.${playStyle(recap)}`), label: t("recap:page.style") },
  ];
  if (streak && streak.count > 1) {
    facts.push({
      value: `${streak.count} ${t("recap:streak.unit", { count: streak.count })}`,
      label: format.date(streak.to),
    });
  }
  if (arena && arena.wins > 0) {
    facts.push({ value: arena.name, label: t("recap:arenas.wins", { count: arena.wins }) });
  }
  if (recap.mates[0]) {
    facts.push({
      value: recap.mates[0].name,
      label: t("recap:mates.together", { count: recap.mates[0].matches }),
    });
  }
  if (mmr) {
    facts.push({
      value: `${format.number(mmr.peak)} MMR`,
      label: `${t(`history:playlists.${mmr.playlist.toLowerCase()}`, { defaultValue: mmr.playlist })}, ${format.date(mmr.peakDate)}`,
    });
  }

  return (
    <div className="mt-5 grid gap-5">
      <section className="rounded-xl border border-border-subtle bg-bg-elevated p-6">
        <h3 className="text-[15px] font-semibold text-text-primary">
          {recap.days.length} {t("recap:calendar.title")}
        </h3>
        <YearMap recap={recap} />
      </section>

      <dl className="grid grid-cols-5 divide-x divide-border-subtle rounded-xl border border-border-subtle bg-bg-elevated py-5">
        {numbers.map(([label, value]) => (
          <div key={label} className="flex flex-col-reverse px-6">
            <dt className="text-[13px] text-text-secondary">{label}</dt>
            <dd className="text-[28px] font-semibold tabular-nums tracking-tight text-text-primary">
              {format.number(value)}
            </dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-5 lg:grid-cols-[3fr_2fr]">
        <ul className="flex flex-col divide-y divide-border-subtle rounded-xl border border-border-subtle bg-bg-elevated px-6 py-2">
          {facts.map(({ value, label }) => (
            <li key={`${value}-${label}`} className="flex flex-1 items-center justify-between gap-6 py-3.5">
              <span className="min-w-0 truncate text-[17px] font-semibold text-text-primary">{value}</span>
              <span className="shrink-0 text-[13px] text-text-secondary">{label}</span>
            </li>
          ))}
        </ul>
        {seasons.length > 0 && (
          <ul className="divide-y divide-border-subtle rounded-xl border border-border-subtle bg-bg-elevated px-6 py-2">
            {seasons.map(({ season, matches, wins }) => (
              <li key={season.number} className="flex items-center gap-3 py-3">
                <SeasonEmblem season={season.number} size={34} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-text-primary">
                    {t(`common:seasons.names.${season.number}`)}
                  </span>
                  <span className="text-[13px] text-text-secondary">
                    {t("recap:seasons.matches", { count: matches })}
                  </span>
                </span>
                <span className="text-sm font-semibold tabular-nums text-text-primary">
                  {percent(wins, matches)}%
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const CELL = 14;

/** The year in squares, one column per week, Monday on top. */
function YearMap({ recap }: { recap: YearRecap }) {
  const { t } = useTranslation("recap");
  const format = useRecapFormat();
  const days = useMemo(() => calendarDays(recap), [recap]);
  const most = Math.max(...days.map((day) => day.matches), 1);
  const [over, setOver] = useState<number | null>(null);
  const weeks = days[days.length - 1].week + 1;
  const day = over === null ? null : days[over];

  return (
    <figure className="mt-4">
      <svg
        viewBox={`0 0 ${weeks * CELL} ${7 * CELL + 18}`}
        className="w-full"
        role="img"
        aria-label={`${recap.days.length} ${t("calendar.title")}`}
        onPointerLeave={() => setOver(null)}
      >
        {days.map((entry, index) => (
          <rect
            key={entry.date}
            x={entry.week * CELL + 1}
            y={entry.weekday * CELL + 1}
            width={CELL - 2.5}
            height={CELL - 2.5}
            rx={2.6}
            onPointerEnter={() => setOver(index)}
            className={cn(over === index && "stroke-text-primary")}
            strokeWidth={1.4}
            fill={
              entry.matches === 0
                ? "var(--line-subtle)"
                : entry.wins * 2 > entry.matches
                  ? "var(--success)"
                  : "var(--info)"
            }
            fillOpacity={entry.matches === 0 ? 1 : 0.35 + (entry.matches / most) * 0.65}
          />
        ))}
        {Array.from({ length: 12 }, (_, month) => {
          const first = days.find((entry) => Number(entry.date.slice(5, 7)) === month + 1);
          return (
            <text
              key={month}
              x={((first?.week ?? 0) + 1) * CELL}
              y={7 * CELL + 14}
              className="fill-text-tertiary text-[10px]"
            >
              {format.month(month)}
            </text>
          );
        })}
      </svg>
      <figcaption className="mt-2 flex min-h-5 flex-wrap gap-x-5 text-[13px] text-text-secondary" aria-live="off">
        {day ? (
          <span>
            <span className="font-semibold text-text-primary">{format.date(day.date)}</span>{" "}
            {day.matches === 0
              ? t("calendar.rest")
              : t("calendar.day", { count: day.matches, wins: day.wins })}
          </span>
        ) : (
          (["won", "lost"] as const).map((key) => (
            <span key={key} className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 rounded-[3px]"
                style={{
                  background:
                    key === "won" ? "var(--success)" : "var(--info)",
                }}
              />
              {t(`calendar.${key}`)}
            </span>
          ))
        )}
      </figcaption>
    </figure>
  );
}
