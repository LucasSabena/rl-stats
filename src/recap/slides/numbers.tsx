import { useMemo } from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { useAfter, useNews, useStory } from "../context";
import { Copy, Count, Enter, Pin, Rise } from "../parts";
import { busiestDay, indexOfMax, mainMmr, type CalendarDay } from "../story";
import { mmrProgress, ringGap, ringsOf, ringTime, winsAt, yearProgress } from "../timing";
import { useRecapFormat } from "../useRecapFormat";
import { useClockValue } from "../useClockValue";

export function Time() {
  const { t } = useTranslation("recap");
  const { recap, calm } = useStory();
  const format = useRecapFormat();
  const hours = Math.max(1, Math.round(recap.playSeconds / 3600));
  const training = Math.round(recap.trainingSeconds / 3600);
  const days = Math.floor(hours / 24);
  const peak = indexOfMax(recap.hours);
  const most = Math.max(...recap.hours, 1);

  return (
    <Copy>
      <p className="rc-line">
        <Rise>{t("time.before")}</Rise>
      </p>
      <h2 className="rc-big mt-[0.05em]">
        <span className="block text-[13em]">
          <Rise delay={0.08}>
            <Count to={hours} />
          </Rise>
        </span>
        <span className="block text-[4.6em]">
          <Rise delay={0.2}>{t("time.unit", { count: hours })}</Rise>
        </span>
      </h2>
      <p className="rc-line mt-[0.35em]">
        <Rise delay={0.3}>{t("time.after")}</Rise>
      </p>
      <Enter delay={1.9} className="mt-[1.2em] max-w-[17em] text-[1.15em] text-[var(--rc-soft)]">
        {days > 0 && <p>{t("time.days", { count: days })}</p>}
        {training > 0 && <p>{t("time.training", { count: training })}</p>}
      </Enter>

      <Enter delay={2.6} className="mt-auto w-[33em]">
        <div role="img" aria-label={t("time.chart")} className="flex h-[5.4em] items-end gap-[0.28em]">
          {recap.hours.map((matches, hour) => (
            <motion.span
              key={hour}
              className="flex-1 rounded-t-[0.25em]"
              style={{
                background: hour === peak ? "var(--rc-pop)" : "currentColor",
                opacity: hour === peak ? 1 : 0.32,
                height: `${Math.max(3, (matches / most) * 100)}%`,
                transformOrigin: "bottom",
              }}
              initial={{ scaleY: calm ? 1 : 0 }}
              animate={{ scaleY: 1 }}
              transition={{ delay: 2.7 + hour * 0.025, type: "spring", stiffness: 260, damping: 18 }}
            />
          ))}
        </div>
        <p className="mt-[0.7em] text-[1.15em] font-bold">
          {t("time.peak", { hour: format.hour(peak) })}, {t("time.favourite", { weekday: format.weekday(indexOfMax(recap.weekdays)) })}
        </p>
      </Enter>
    </Copy>
  );
}

function dayText(t: ReturnType<typeof useTranslation<"recap">>["t"], day: { matches: number; wins: number }) {
  return day.matches === 0 ? t("calendar.rest") : t("calendar.day", { count: day.matches, wins: day.wins });
}

export function Calendar() {
  const { t } = useTranslation("recap");
  const { recap, hasStage } = useStory();
  const format = useRecapFormat();
  const day = useNews<CalendarDay>("day");
  // The legend waits for the camera to pull back from the road.
  const done = useAfter(6.4);
  const best = busiestDay(recap);
  const run = recap.longestDayRun;
  // Jumps with the car: the days it already drove past.
  const shown = useClockValue((time) => {
    const limit = yearProgress(time);
    return Math.round(recap.days.length * limit);
  });

  return (
    <>
      {/* The towers fade out before they reach the text. */}
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-0 h-[46%]"
        style={{ background: "linear-gradient(var(--rc-sky) 38%, transparent)" }}
      />
      <Copy>
        <h2 className="flex items-end gap-[1em]">
          <span className="rc-big text-[8.6em] tabular-nums">
            <Rise>{format.number(shown)}</Rise>
          </span>
          <span className="rc-big pb-[0.18em] text-[2.6em]">
            <Rise delay={0.12}>{t("calendar.title", { count: shown })}</Rise>
          </span>
        </h2>
        {run && run.count >= 3 && (
          <Enter delay={0.5} className="rc-line mt-[0.3em] max-w-[30em]">
            {t("calendar.run", { count: run.count, from: format.date(run.from), to: format.date(run.to) })}
          </Enter>
        )}
        {done && (
          <Enter className="mt-auto flex flex-wrap items-center gap-x-[2em] gap-y-[0.4em] text-[1.05em]">
            {(["won", "lost"] as const).map((key) => (
              <span key={key} className="flex items-center gap-[0.55em]">
                <span
                  className="h-[0.95em] w-[0.95em] rounded-[0.25em]"
                  style={{ background: key === "won" ? "var(--rc-pop)" : "#5d7bff" }}
                />
                {t(`calendar.${key}`)}
              </span>
            ))}
            {hasStage && <span className="text-[var(--rc-soft)]">{t("calendar.hint")}</span>}
          </Enter>
        )}
      </Copy>
      {Array.from({ length: 12 }, (_, month) => (
        <Pin key={month} name={`month-${month}`} className="text-[0.95em] font-semibold text-[var(--rc-soft)]">
          {format.month(month)}
        </Pin>
      ))}
      {best && (
        <Pin name="best" className={day ? "invisible" : undefined}>
          <span className="rc-tag mb-[0.5em] text-center text-[1.05em]">
            {format.date(best.key)}
            <span className="block text-[0.86em] font-semibold opacity-80">
              {t("calendar.best", { count: best.matches })}
            </span>
          </span>
        </Pin>
      )}
      <Pin name="day" className="z-10 duration-75">
        {day && (
          <span className="rc-tag mb-[0.5em] text-center text-[1.05em]">
            {format.date(day.date)}
            <span className="block text-[0.86em] font-semibold opacity-80">{dayText(t, day)}</span>
          </span>
        )}
      </Pin>
    </>
  );
}

export function Streak() {
  const { t } = useTranslation("recap");
  const { recap } = useStory();
  const format = useRecapFormat();
  const best = recap.bestStreak;
  const total = best?.count ?? 0;
  const wins = useClockValue((time) => winsAt(time, total));
  const done = useAfter(ringTime(ringsOf(total) - 1, total) + 0.35);
  if (!best) return null;
  const worst = recap.worstStreak?.count ?? 0;

  return (
    <Copy>
      <h2 className="rc-big">
        <span className="block text-[17em] tabular-nums">
          <motion.span
            key={wins}
            className="inline-block"
            initial={{ scale: 1.16, rotate: -2 }}
            animate={{ scale: 1, rotate: 0 }}
            transition={{ duration: Math.min(0.3, ringGap(total)), ease: "easeOut" }}
          >
            {wins}
          </motion.span>
        </span>
        <span className="block max-w-[7em] text-[3.9em]">
          <Rise delay={0.15}>{t("streak.unit", { count: wins })}</Rise>
        </span>
      </h2>
      {done && (
        <Enter className="mt-[1.6em] max-w-[24em]">
          <p className="rc-line">
            {best.from === best.to
              ? t("streak.day", { from: format.date(best.from) })
              : t("streak.range", { from: format.date(best.from), to: format.date(best.to) })}
          </p>
          {worst >= 2 && (
            <p className="mt-[0.8em] text-[1.15em] text-[var(--rc-soft)]">{t("streak.worst", { count: worst })}</p>
          )}
        </Enter>
      )}
    </Copy>
  );
}

export function Mmr() {
  const { t } = useTranslation(["recap", "history"]);
  const { recap, hasStage } = useStory();
  const format = useRecapFormat();
  const line = useMemo(() => mainMmr(recap), [recap]);
  const scrub = useNews<number>("mmr");
  const driven = useClockValue((time) => Math.round(mmrProgress(time) * ((line?.points.length ?? 1) - 1)));
  const done = useAfter(6.2);
  if (!line) return null;

  const index = scrub === null ? driven : Math.round(scrub * (line.points.length - 1));
  const [date, value] = line.points[index];
  const change = line.end - line.start;
  const playlist = t(`history:playlists.${line.playlist.toLowerCase()}`, { defaultValue: line.playlist });

  return (
    <>
      <Copy>
        <h2>
          <span className="rc-big block text-[9.6em] tabular-nums">
            <Rise>{format.number(value)}</Rise>
          </span>
          <span className="rc-line block">
            MMR, {format.date(date)}
          </span>
        </h2>
        {done && (
          <Enter className="mt-[1.6em]">
            <p className="rc-big text-[2.6em]">
              {t(change > 0 ? "recap:mmr.up" : change < 0 ? "recap:mmr.down" : "recap:mmr.same", {
                count: Math.abs(change),
              })}
            </p>
            <p className="mt-[0.7em] text-[1.15em] text-[var(--rc-soft)]">
              {t("recap:mmr.text", {
                playlist,
                start: format.number(line.start),
                end: format.number(line.end),
              })}
            </p>
          </Enter>
        )}
        {done && hasStage && (
          <Enter delay={0.4} className="mt-auto text-[1.05em] text-[var(--rc-soft)]">
            {t("recap:mmr.hint")}
          </Enter>
        )}
      </Copy>
      <Pin name="peak">
        <span className="rc-tag mb-[0.4em] text-center text-[1.05em]">
          {t("recap:mmr.peak", { value: format.number(line.peak) })}
          <span className="block text-[0.86em] font-semibold opacity-80">
            {t("recap:mmr.peakDate", { date: format.date(line.peakDate) })}
          </span>
        </span>
      </Pin>
    </>
  );
}
