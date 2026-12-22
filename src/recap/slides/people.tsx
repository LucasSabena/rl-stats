import { useEffect, useMemo, useRef } from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { SeasonArt } from "@/components/seasons/SeasonArt";
import { SeasonEmblem } from "@/components/seasons/SeasonEmblem";
import { MoodFace } from "@/components/mood/MoodFace";
import { isMoodKey, moodLabelKey, MOOD_COLORS } from "@/lib/moods";
import { cn } from "@/lib/utils";
import { useStory } from "../context";
import { Copy, Enter, Pin, Rise } from "../parts";
import { moodTotal, percent, seasonShares } from "../story";
import { useRecapFormat } from "../useRecapFormat";

export function Seasons() {
  const { t } = useTranslation(["recap", "common"]);
  const { recap, play } = useStory();
  const shares = useMemo(() => seasonShares(recap), [recap]);
  // A handful of lucky matches does not make a best season.
  const best = shares
    .filter((share) => share.matches >= Math.max(5, recap.matches * 0.08))
    .sort((a, b) => b.wins / b.matches - a.wins / a.matches)[0];
  const nameOf = (season: number) => t(`common:seasons.names.${season}`);

  return (
    <Copy>
      <h2 className="rc-big text-[5.4em]">
        <Rise>{t("recap:seasons.title", { count: shares.length })}</Rise>
      </h2>
      {best && (
        <Enter delay={0.3} className="rc-line mt-[0.5em] max-w-[30em]">
          {t("recap:seasons.text", {
            name: nameOf(best.season.number),
            rate: percent(best.wins, best.matches),
          })}
        </Enter>
      )}
      <div className="mt-auto flex h-[24em] gap-[1em]">
        {shares.map(({ season, matches, wins }, index) => (
          <motion.div
            key={season.number}
            className="pointer-events-auto relative min-w-0 overflow-hidden rounded-[1.6em] text-white"
            style={{ flexBasis: 0 }}
            initial={{ y: "10em", opacity: 0, rotate: 5, flexGrow: 1 }}
            animate={{ y: 0, opacity: 1, rotate: 0, flexGrow: 1 }}
            whileHover={{ y: "-0.8em", flexGrow: 1.5 }}
            onHoverStart={() => play("tick", { volume: 0.4 })}
            transition={{
              default: { type: "spring", stiffness: 210, damping: 21 },
              y: { delay: 0.4 + index * 0.12, type: "spring", stiffness: 200, damping: 20 },
            }}
          >
            <SeasonArt season={season} />
            <span className="absolute inset-0 bg-[linear-gradient(to_top,#05081aeb,#05081a80_42%,transparent_72%)]" />
            <SeasonEmblem season={season.number} size={64} className="absolute left-[1.1em] top-[1.1em] h-[5em] w-[5em]" />
            <span className="absolute inset-x-[1.3em] bottom-[1.2em]">
              <span className="block text-[1.7em] font-extrabold leading-[1.08]">{nameOf(season.number)}</span>
              <span className="mt-[0.5em] block text-[1.1em]">
                {t("recap:seasons.matches", { count: matches })}
                <br />
                {t("recap:seasons.won", { rate: percent(wins, matches) })}
              </span>
            </span>
          </motion.div>
        ))}
      </div>
    </Copy>
  );
}

export function Mates() {
  const { t } = useTranslation("recap");
  const { recap, hasStage } = useStory();
  const format = useRecapFormat();
  const mates = recap.mates.slice(0, 3);
  const rival = recap.rivals[0];
  const details = (mate: (typeof mates)[number]) => (
    <>
      <span className="block max-w-[11em] truncate text-[1.35em] font-extrabold leading-tight">{mate.name}</span>
      <span className="block text-[0.95em] font-semibold opacity-85">
        {t("mates.together", { count: mate.matches })}
        <br />
        {t("mates.won", { rate: percent(mate.wins, mate.matches) })}
      </span>
    </>
  );

  return (
    <>
      <Copy>
        <h2 className="rc-big max-w-[5em] text-[6.6em]">
          <Rise>{t("mates.title")}</Rise>
        </h2>
        {!hasStage && (
          <ol className="my-[2em] grid gap-[1.2em]">
            {mates.map((mate) => (
              <li key={mate.id}>{details(mate)}</li>
            ))}
          </ol>
        )}
        <Enter delay={2.4} className="mt-auto max-w-[21em]">
          {rival && rival.matches >= 2 && (
            <p className="rc-line">
              {t("mates.rival", { name: rival.name, count: rival.matches, wins: rival.wins })}
            </p>
          )}
          {recap.peopleMet > 0 && (
            <p className="mt-[0.8em] text-[1.15em] text-[var(--rc-soft)]">
              {t("mates.people", { people: format.number(recap.peopleMet) })}
            </p>
          )}
        </Enter>
      </Copy>
      {hasStage &&
        mates.map((mate, index) => (
          <Pin key={mate.id} name={`mate-${index}`}>
            <span className="rc-tag text-center">{details(mate)}</span>
          </Pin>
        ))}
    </>
  );
}

const MAX_FACES = 70;

interface Face {
  mood: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  delay: number;
}

/** One face per rated match, piling up at the bottom of the screen. */
function FacePile({ moods }: { moods: { key: string; matches: number }[] }) {
  const { clock, play } = useStory();
  const box = useRef<HTMLDivElement>(null);
  const items = useRef<(HTMLDivElement | null)[]>([]);
  const faces = useMemo(() => {
    const total = moods.reduce((sum, mood) => sum + mood.matches, 0);
    const scale = Math.min(1, MAX_FACES / total);
    const list = moods.flatMap(({ key, matches }) =>
      Array.from({ length: Math.max(1, Math.round(matches * scale)) }, () => key),
    );
    // Shuffled so that the colors fall mixed, not in blocks.
    return list
      .map((mood) => ({ mood, order: Math.random() }))
      .sort((a, b) => a.order - b.order)
      .map(({ mood }) => mood);
  }, [moods]);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    // Whatever the amount, the pile takes about a quarter of the room.
    const radius = Math.min(height * 0.13, Math.sqrt((width * height * 0.25) / (faces.length * Math.PI)));
    const state: Face[] = faces.map((mood, i) => ({
      mood,
      x: radius + Math.random() * (width - radius * 2),
      y: -radius * 2 - Math.random() * height * 0.3,
      vx: (Math.random() - 0.5) * 120,
      vy: 0,
      angle: (Math.random() - 0.5) * 50,
      delay: 0.3 + (i / faces.length) * 2.2,
    }));
    items.current.forEach((item) => {
      if (item) item.style.width = item.style.height = `${radius * 2}px`;
    });
    const pointer = { x: -9999, y: -9999, dx: 0, dy: 0 };
    const move = (event: PointerEvent) => {
      const bounds = element.getBoundingClientRect();
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      pointer.dx = pointer.x < -999 ? 0 : x - pointer.x;
      pointer.dy = pointer.x < -999 ? 0 : y - pointer.y;
      pointer.x = x;
      pointer.y = y;
    };
    const gravity = height * 3.4;
    let last = clock.get();
    let landed = 0;
    const step = (dt: number, now: number) => {
      const reach = radius * 1.9;
      for (const face of state) {
        if (now < face.delay) continue;
        face.vy += gravity * dt;
        const px = face.x - pointer.x;
        const py = face.y - pointer.y;
        const near = Math.hypot(px, py);
        if (near < reach) {
          const push = (1 - near / reach) * 2600 * dt;
          face.vx += (px / (near || 1)) * push * 3 + pointer.dx * 2.4;
          face.vy += (py / (near || 1)) * push * 3 + pointer.dy * 2.4;
        }
        face.vx = Math.max(-1800, Math.min(1800, face.vx * Math.exp(-0.8 * dt)));
        face.vy = Math.max(-1800, Math.min(2600, face.vy));
        face.x += face.vx * dt;
        face.y += face.vy * dt;
        face.angle += (face.vx / radius) * dt * 40;
        if (face.x < radius || face.x > width - radius) {
          face.x = Math.max(radius, Math.min(width - radius, face.x));
          face.vx *= -0.5;
        }
        if (face.y > height - radius) {
          if (face.vy > height * 0.9 && landed < 14) {
            landed++;
            play("pop", { volume: 0.35, rate: 0.7 + Math.random() * 0.7 });
          }
          face.y = height - radius;
          face.vy *= -0.32;
          face.vx *= 0.96;
        }
      }
      for (let pass = 0; pass < 3; pass++)
        for (let i = 0; i < state.length; i++)
          for (let j = i + 1; j < state.length; j++) {
            const a = state[i];
            const b = state[j];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const distance = Math.hypot(dx, dy);
            const gap = radius * 2 - distance;
            if (gap <= 0 || distance === 0) continue;
            const nx = dx / distance;
            const ny = dy / distance;
            a.x -= (nx * gap) / 2;
            a.y -= (ny * gap) / 2;
            b.x += (nx * gap) / 2;
            b.y += (ny * gap) / 2;
            const closing = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
            if (closing >= 0) continue;
            a.vx += nx * closing * 0.62;
            a.vy += ny * closing * 0.62;
            b.vx -= nx * closing * 0.62;
            b.vy -= ny * closing * 0.62;
          }
    };
    const stop = clock.on("change", (now) => {
      const dt = Math.min(0.05, Math.max(0, now - last));
      last = now;
      const steps = Math.max(1, Math.ceil(dt / 0.012));
      for (let i = 0; i < steps; i++) step(dt / steps, now);
      pointer.dx = pointer.dy = 0;
      state.forEach((face, i) => {
        const item = items.current[i];
        if (!item) return;
        item.style.transform = `translate(${face.x - radius}px, ${Math.min(face.y, height) - radius}px) rotate(${face.angle}deg)`;
      });
    });
    window.addEventListener("pointermove", move);
    return () => {
      stop();
      window.removeEventListener("pointermove", move);
    };
  }, [faces, clock, play]);

  return (
    <div ref={box} aria-hidden="true" className="absolute inset-0 overflow-hidden">
      {faces.map((mood, index) => (
        <div
          key={index}
          ref={(item) => {
            items.current[index] = item;
          }}
          style={{ transform: "translateY(-40em)" }}
          className="absolute left-0 top-0 will-change-transform [&>svg]:h-full [&>svg]:w-full"
        >
          <MoodFace mood={mood} size={96} />
        </div>
      ))}
    </div>
  );
}

export function Mood() {
  const { t } = useTranslation(["recap", "mood"]);
  const { recap } = useStory();
  const moods = recap.moods.filter((mood) => isMoodKey(mood.key));
  const total = moodTotal(recap);
  const top = [...moods].sort((a, b) => b.matches - a.matches)[0];

  return (
    <>
      <FacePile moods={moods} />
      <Copy>
        <h2 className="rc-big max-w-[9em] text-[6.4em]">
          <Rise>{t("recap:mood.title")}</Rise>
        </h2>
        <Enter delay={0.4} className="rc-line mt-[0.6em] max-w-[24em]">
          {t("recap:mood.text", { count: total, mood: t(moodLabelKey(top.key)).toLowerCase() })}
        </Enter>
        <Enter delay={0.8} className="mt-[1.4em] flex flex-wrap gap-[0.7em]">
          {moods.map(({ key, matches }) => (
            <span
              key={key}
              className={cn("flex items-center gap-[0.5em] rounded-full py-[0.35em] pl-[0.35em] pr-[0.9em] font-extrabold text-[#0b1a20]")}
              style={{ background: isMoodKey(key) ? MOOD_COLORS[key] : undefined }}
            >
              <span className="[&>svg]:h-[2em] [&>svg]:w-[2em]">
                <MoodFace mood={key} label={t(moodLabelKey(key))} />
              </span>
              {matches}
            </span>
          ))}
        </Enter>
        <Enter delay={2.4} className="mt-[1em] text-[1.05em] text-[var(--rc-soft)]">
          {t("recap:mood.hint")}
        </Enter>
      </Copy>
    </>
  );
}
