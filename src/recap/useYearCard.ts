import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSettings } from "@/hooks/useSettings";
import type { YearRecap } from "@/lib/api";
import { shareIdentity } from "@/lib/share/build";
import type { YearCard } from "@/lib/share/model";
import { coverOf } from "./look";
import { calendarDays, mainMmr, percent, playStyle } from "./story";
import { useRecapFormat } from "./useRecapFormat";

/** The year as an image to share. */
export function useYearCard(recap: YearRecap): YearCard {
  const { t } = useTranslation(["recap", "share", "common"]);
  const { data: settings } = useSettings();
  const format = useRecapFormat();

  return useMemo(() => {
    const hours = Math.round(recap.playSeconds / 3600);
    const days = calendarDays(recap);
    const most = Math.max(...days.map((day) => day.matches), 1);
    const mmr = mainMmr(recap);
    const mate = recap.mates[0];
    const facts = [
      t("share:facts.goalsInMatches", {
        goals: format.number(recap.goals),
        matches: format.number(recap.matches),
      }),
    ];
    if (hours >= 1) facts.push(t("recap:share.hours", { count: hours }));
    if (recap.bestStreak && recap.bestStreak.count >= 3) {
      facts.push(t("share:facts.streak", { count: recap.bestStreak.count }));
    }
    if (mmr && mmr.end > mmr.start) {
      facts.push(t("recap:share.mmr", { points: format.number(mmr.end - mmr.start) }));
    }
    facts.push(t("recap:share.style", { style: t(`recap:style.kinds.${playStyle(recap)}`) }));
    if (mate) facts.splice(3, 0, t("share:facts.mateMatches", { count: mate.matches, name: mate.name }));

    return {
      kind: "year",
      slug: String(recap.year),
      date: t("recap:share.title", { year: recap.year }),
      facts,
      names: mate ? [mate.name] : [],
      year: String(recap.year),
      player: shareIdentity(settings, t("common:self")).name,
      color: coverOf(recap.year),
      stats: [
        { label: t("recap:final.matches"), value: format.number(recap.matches) },
        { label: t("recap:final.winRate"), value: `${percent(recap.wins, recap.matches)}%` },
        { label: t("recap:final.hours"), value: format.number(hours) },
        { label: t("recap:final.goals"), value: format.number(recap.goals) },
        { label: t("recap:final.saves"), value: format.number(recap.saves) },
        { label: t("recap:final.mvps"), value: format.number(recap.mvps) },
      ],
      days: days.map(({ week, weekday, matches, wins }) => ({
        week,
        weekday,
        level: matches / most,
        won: wins * 2 > matches,
      })),
    };
  }, [recap, settings, format, t]);
}
