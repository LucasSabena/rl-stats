import { useTranslation } from "react-i18next";
import { Check, RotateCcw, Share2 } from "lucide-react";
import { getArenaDisplayName } from "@/lib/arenaMap";
import { useStory } from "../context";
import { Copy, Enter, Rise } from "../parts";
import { isOpen, percent } from "../story";
import { useRecapFormat } from "../useRecapFormat";

export function Match() {
  const { t } = useTranslation("recap");
  const { recap, openMatch } = useStory();
  const format = useRecapFormat();
  const best = recap.bestMatch;
  if (!best) return null;
  const { matchId } = best;
  const stats = (["goals", "assists", "saves"] as const).filter((stat) => best[stat] > 0);

  return (
    <Copy>
      <p className="rc-line">
        <Rise>{t("match.title")}</Rise>
      </p>
      <h2 className="rc-big text-[11.5em] tabular-nums">
        <Rise delay={0.1}>
          {best.scoreFor}–{best.scoreAgainst}
        </Rise>
      </h2>
      <Enter delay={0.4} className="mt-[0.4em]">
        <p className="rc-line">
          {format.date(best.date)}
          {best.arena && `, ${getArenaDisplayName(best.arena)}`}
        </p>
        {best.overtime && <p className="text-[1.15em] text-[var(--rc-soft)]">{t("match.overtime")}</p>}
      </Enter>
      <Enter delay={2.6} className="mt-auto">
        <p className="rc-big text-[3.3em]">
          {format.number(best.points)} {t("match.points")}
        </p>
        <p className="rc-line mt-[0.4em]">
          {stats.map((stat) => `${best[stat]} ${t(`match.${stat}`, { count: best[stat] })}`).join(", ")}
        </p>
        {matchId !== null && (
          <button
            type="button"
            onClick={() => openMatch(matchId)}
            className="rc-button rc-button-quiet pointer-events-auto mt-[1.4em]"
          >
            {t("match.open")}
          </button>
        )}
      </Enter>
    </Copy>
  );
}

export function Final() {
  const { t } = useTranslation("recap");
  const { recap, quiz, share, restart, close } = useStory();
  const format = useRecapFormat();
  const answers = Object.values(quiz);
  const stats: [string, string][] = [
    [t("final.matches"), format.number(recap.matches)],
    [t("final.winRate"), `${percent(recap.wins, recap.matches)}%`],
    [t("final.hours"), format.number(Math.round(recap.playSeconds / 3600))],
    [t("final.goals"), format.number(recap.goals)],
    [t("final.saves"), format.number(recap.saves)],
    [t("final.mvps"), format.number(recap.mvps)],
  ];

  return (
    <Copy className="justify-center">
      <h2 className="rc-big max-w-[8.4em] text-[4.9em]">
        <Rise>{t(isOpen(recap) ? "final.open" : "final.title", { year: recap.year })}</Rise>
      </h2>
      <dl className="mt-[2.2em] grid w-[30em] grid-cols-3 gap-x-[1.6em] gap-y-[1.4em]">
        {stats.map(([label, value], index) => (
          <Enter key={label} delay={0.3 + index * 0.07} className="flex flex-col-reverse">
            <dt className="text-[1.1em] text-[var(--rc-soft)]">{label}</dt>
            <dd className="rc-big text-[3em] tabular-nums">{value}</dd>
          </Enter>
        ))}
      </dl>
      {answers.length > 0 && (
        <Enter delay={0.8} className="rc-line mt-[1.4em]">
          {t("final.quiz", { right: answers.filter(Boolean).length, total: answers.length })}
        </Enter>
      )}
      <Enter delay={0.95} className="pointer-events-auto mt-[2em] flex flex-wrap gap-[0.8em]">
        <button type="button" data-choice onClick={share} className="rc-button text-[1.1em]">
          <Share2 className="h-[1.15em] w-[1.15em]" aria-hidden="true" />
          {t("final.share")}
        </button>
        <button type="button" data-choice onClick={restart} className="rc-button rc-button-quiet text-[1.1em]">
          <RotateCcw className="h-[1.15em] w-[1.15em]" aria-hidden="true" />
          {t("final.replay")}
        </button>
        <button type="button" data-choice onClick={close} className="rc-button rc-button-quiet text-[1.1em]">
          <Check className="h-[1.15em] w-[1.15em]" aria-hidden="true" />
          {t("final.close")}
        </button>
      </Enter>
    </Copy>
  );
}
