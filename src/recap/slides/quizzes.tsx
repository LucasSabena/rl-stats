import { useState } from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { getArenaImagePath } from "@/lib/arenaMap";
import { cn } from "@/lib/utils";
import { useClaim, useStory } from "../context";
import { Copy, Count, Enter, Rise } from "../parts";
import { ballsFor } from "../stage/balls";
import { arenaQuiz, goalsQuiz, playStyle, type PlayStyle } from "../story";
import { useRecapFormat } from "../useRecapFormat";

/** `null` while it waits, "skip" when they went on without guessing. */
type Guess<T> = T | "skip" | null;

export function Goals() {
  const { t } = useTranslation("recap");
  const { recap, answer, release, signal, play, hasStage } = useStory();
  const format = useRecapFormat();
  const [quiz] = useState(() => goalsQuiz(recap));
  const [guess, setGuess] = useState<Guess<number>>(null);
  const settle = (value: number | "skip") => {
    if (guess !== null) return;
    setGuess(value);
    const right = value === quiz.answer;
    if (value !== "skip") answer("goals", right);
    play(right ? "right" : value === "skip" ? "pop" : "wrong");
    window.setTimeout(() => play("goal", { volume: 0.8 }), 160);
    signal("answer");
    release();
  };
  useClaim({ next: () => settle("skip") }, guess === null);

  if (guess === null) {
    return (
      <Copy>
        <h2 className="rc-big max-w-[8.6em] text-[5.6em]">
          <Rise>{t("goals.question")}</Rise>
        </h2>
        <div className="mt-auto grid grid-cols-4 gap-[1em]">
          {quiz.options.map((option, index) => (
            <motion.button
              key={option}
              type="button"
              data-choice
              onClick={() => settle(option)}
              className="pointer-events-auto rounded-[1.4em] bg-[var(--rc-ink)] px-[0.6em] py-[1.1em] text-white transition-colors hover:bg-white hover:text-[var(--rc-ink)]"
              initial={{ y: "4em", opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              whileHover={{ y: "-0.5em", rotate: index % 2 ? 1.5 : -1.5 }}
              whileTap={{ scale: 0.95 }}
              transition={{ delay: 0.35 + index * 0.07, type: "spring", stiffness: 260, damping: 19 }}
            >
              <span className="rc-big text-[3.9em]">{format.number(option)}</span>
            </motion.button>
          ))}
        </div>
      </Copy>
    );
  }

  const { each } = ballsFor(recap.goals);
  const minutes = recap.playSeconds / 60 / recap.goals;
  return (
    <Copy>
      <p className="rc-line rc-rim">
        <Rise>
          {guess === "skip"
            ? t("goals.skipped")
            : guess === quiz.answer
              ? t("goals.right")
              : t("goals.wrong", { guess: format.number(guess) })}
        </Rise>
      </p>
      <h2 className="rc-big rc-rim flex items-end gap-[1.8em]">
        <span className="text-[11em]">
          <Rise delay={0.08}>
            <Count to={recap.goals} start={0.2} seconds={2.6} />
          </Rise>
        </span>
        <span className="pb-[0.3em] text-[3.6em]">
          <Rise delay={0.2}>{t("goals.unit")}</Rise>
        </span>
      </h2>
      <Enter delay={2.6} className="mt-auto max-w-[52em] self-start rounded-[1em] bg-[var(--rc-ink)] px-[1.3em] py-[0.9em] text-white">
        <p className="rc-line">
          {t("goals.every", { minutes: minutes < 10 ? format.decimal(minutes) : format.number(Math.round(minutes)) })}
        </p>
        {hasStage && (
          <p className="mt-[0.2em] text-[1.05em] opacity-85">
            {t("goals.drive")} {each > 1 && t("goals.ball", { count: each })}
          </p>
        )}
      </Enter>
    </Copy>
  );
}

export function Arenas() {
  const { t } = useTranslation("recap");
  const { recap, answer, release, signal, play } = useStory();
  const [quiz] = useState(() => arenaQuiz(recap));
  const [guess, setGuess] = useState<Guess<string>>(null);
  const settle = (name: string) => {
    if (guess !== null || !quiz) return;
    setGuess(name);
    const right = name === quiz.answer.name;
    if (name !== "skip") answer("arenas", right);
    play(right ? "right" : name === "skip" ? "pop" : "wrong");
    signal("answer", right ? 1 : 0);
    release();
  };
  useClaim({ next: () => settle("skip") }, guess === null);
  if (!quiz) return null;

  const title =
    guess === null
      ? t("arenas.question")
      : guess === quiz.answer.name
        ? t("arenas.right")
        : t(guess === "skip" ? "arenas.skipped" : "arenas.wrong", { name: quiz.answer.name });

  return (
    <Copy>
      <h2 key={title} className="rc-big max-w-[11em] text-[4.7em]">
        <Rise>{title}</Rise>
      </h2>
      <div className="mt-auto grid grid-cols-3 gap-[1.4em]">
        {quiz.options.map((arena, index) => {
          const isAnswer = arena.name === quiz.answer.name;
          const over = guess !== null;
          const image = getArenaImagePath(arena.key);
          return (
            <motion.button
              key={arena.name}
              type="button"
              data-choice={over ? undefined : true}
              disabled={over}
              onClick={() => settle(arena.name)}
              className="pointer-events-auto relative h-[21em] overflow-hidden rounded-[1.6em] bg-[var(--rc-floor)] text-left text-white"
              initial={{ y: "8em", opacity: 0, rotate: index - 1 }}
              animate={{
                y: over && isAnswer ? "-1.2em" : 0,
                opacity: 1,
                filter: over && !isAnswer ? "grayscale(1) brightness(0.45)" : "grayscale(0) brightness(1)",
                rotate: 0,
                scale: over && !isAnswer ? 0.95 : 1,
              }}
              whileHover={over ? undefined : { y: "-0.8em" }}
              transition={{ delay: over ? 0 : 0.35 + index * 0.09, type: "spring", stiffness: 230, damping: 20 }}
            >
              {image && <img src={image} alt="" className="absolute inset-0 h-full w-full object-cover" />}
              <span className="absolute inset-0 bg-[linear-gradient(to_top,#050a14f2,#050a1466_38%,transparent_65%)]" />
              <span className="absolute inset-x-[1.3em] bottom-[1.1em]">
                <span className="block text-[1.55em] font-extrabold leading-tight">{arena.name}</span>
                {over && (
                  <motion.span
                    className="mt-[0.15em] block text-[1.15em]"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: 0.15 }}
                  >
                    {t("arenas.wins", { count: arena.wins })}
                  </motion.span>
                )}
              </span>
              {over && (isAnswer || arena.name === guess) && (
                <span
                  className={cn(
                    "absolute inset-0 rounded-[1.6em] border-[0.35em]",
                    isAnswer ? "border-[var(--rc-pop)]" : "border-white/60",
                  )}
                />
              )}
            </motion.button>
          );
        })}
      </div>
    </Copy>
  );
}

const STATS = ["goals", "assists", "saves", "demos"] as const;

export function Style() {
  const { t } = useTranslation("recap");
  const { recap, release, signal, play, hasStage } = useStory();
  const format = useRecapFormat();
  const [open, setOpen] = useState(false);
  const kind: PlayStyle = playStyle(recap);
  const reveal = () => {
    if (open) return;
    setOpen(true);
    play("right");
    signal("answer");
    release();
  };
  useClaim({ next: reveal }, !open);

  if (!open) {
    return (
      <Copy className="justify-center">
        <h2 className="rc-big max-w-[7.6em] text-[5em]">
          <Rise>{t("style.question")}</Rise>
        </h2>
        <Enter delay={0.5} className="mt-[2.4em]">
          <button type="button" data-choice onClick={reveal} className="rc-button pointer-events-auto text-[1.35em]">
            {t("style.reveal")}
          </button>
        </Enter>
      </Copy>
    );
  }

  const averages = STATS.map((stat) => ({ stat, value: recap[stat] / recap.matches }));
  const top = Math.max(...averages.map(({ value }) => value), 0.01);
  return (
    <Copy className="justify-center">
      <h2 className="rc-big text-[6.4em]">
        <Rise>{t(`style.kinds.${kind}`)}</Rise>
      </h2>
      <Enter delay={0.25} className="rc-line mt-[0.6em] max-w-[19em]">
        {t(`style.texts.${kind}`)}
      </Enter>
      <Enter delay={0.5} className="mt-[2.4em] w-[22em]">
        <p className="mb-[0.7em] text-[1.05em] text-[var(--rc-soft)]">{t("style.perMatch")}</p>
        <dl className="grid gap-[0.65em]">
          {averages.map(({ stat, value }, index) => (
            <div key={stat} className="grid grid-cols-[8em_1fr_3em] items-center gap-[0.8em] text-[1.1em]">
              <dt>{t(`style.${stat}`)}</dt>
              <span className="h-[0.75em] overflow-hidden rounded-full bg-white/20">
                <motion.span
                  className="block h-full rounded-full bg-[var(--rc-pop)]"
                  initial={{ width: 0 }}
                  animate={{ width: `${(value / top) * 100}%` }}
                  transition={{ delay: 0.65 + index * 0.1, duration: 0.7, ease: [0.2, 0.8, 0.2, 1] }}
                />
              </span>
              <dd className="text-right font-extrabold tabular-nums">{format.decimal(value)}</dd>
            </div>
          ))}
        </dl>
      </Enter>
      {hasStage && (
        <Enter delay={1.4} className="absolute bottom-[2.6em] left-[4.76em] text-[1.05em] text-[var(--rc-soft)]">
          {t("style.drag")}
        </Enter>
      )}
    </Copy>
  );
}
