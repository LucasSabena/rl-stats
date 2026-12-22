import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useClaim, useStory } from "../context";
import { Copy, Enter, Rise } from "../parts";
import { LAUNCH_SECONDS } from "../timing";
import { useRecapFormat } from "../useRecapFormat";

const ENOUGH = 0.35;
const CIRCLE = 2 * Math.PI * 42;

/** Press and hold to fill the boost, let go to shoot: that starts the year. */
export function Kickoff() {
  const { t } = useTranslation("recap");
  const { recap, clock, signal, setBoost, play, next } = useStory();
  const format = useRecapFormat();
  const [state, setState] = useState<"idle" | "charging" | "short" | "gone">("idle");
  const charge = useRef(0);
  const down = useRef(false);
  const gone = useRef(false);
  const arc = useRef<SVGCircleElement>(null);
  const label = useRef<HTMLSpanElement>(null);

  const launch = useCallback(() => {
    if (gone.current) return;
    gone.current = true;
    down.current = false;
    setState("gone");
    signal("launch");
    setBoost(1);
    window.setTimeout(() => setBoost(0), 420);
    window.setTimeout(next, LAUNCH_SECONDS * 1000 - 380);
  }, [signal, setBoost, next]);

  const hold = useCallback(
    (pressed: boolean) => {
      if (gone.current || pressed === down.current) return;
      down.current = pressed;
      if (pressed) {
        setState("charging");
        play("tick");
      } else if (charge.current >= ENOUGH) launch();
      else {
        setState("short");
        setBoost(0);
      }
    },
    [launch, play, setBoost],
  );
  useClaim({ next: launch, hold });

  useEffect(() => {
    let last = clock.get();
    return clock.on("change", (now) => {
      const dt = Math.max(0, now - last);
      last = now;
      if (gone.current) return;
      const before = charge.current;
      charge.current = Math.min(1, Math.max(0, before + (down.current ? dt / 1.25 : -dt * 1.6)));
      if (charge.current !== before) {
        signal("charge", charge.current);
        setBoost(down.current ? 0.2 + charge.current * 0.8 : 0);
      }
      arc.current?.style.setProperty("stroke-dashoffset", String(CIRCLE * (1 - charge.current)));
      if (label.current) label.current.textContent = String(Math.round(charge.current * 100));
      if (down.current && charge.current === 1) launch();
    });
  }, [clock, signal, setBoost, launch]);
  useEffect(() => () => setBoost(0), [setBoost]);

  return (
    <Copy>
      <h2 className="rc-big text-[9.6em]">
        <Rise>{t("kickoff.title", { year: recap.year })}</Rise>
      </h2>
      <Enter delay={0.35} className="rc-line mt-[0.5em] max-w-[24em]">
        {t("kickoff.text", {
          count: recap.matches,
          from: format.date(recap.firstDate),
          to: format.date(recap.lastDate),
        })}
      </Enter>
      <Enter delay={0.7} className="mt-auto flex items-center gap-[1.2em]">
        <button
          type="button"
          autoFocus
          aria-label={t("kickoff.hold")}
          onPointerDown={(event) => {
            event.stopPropagation();
            event.currentTarget.setPointerCapture(event.pointerId);
            hold(true);
          }}
          onPointerUp={() => hold(false)}
          onPointerCancel={() => hold(false)}
          onContextMenu={(event) => event.preventDefault()}
          className="pointer-events-auto relative grid h-[8.4em] w-[8.4em] shrink-0 touch-none place-items-center rounded-full bg-[color-mix(in_srgb,var(--rc-ink)_12%,transparent)] transition-transform active:scale-95"
        >
          <svg viewBox="0 0 100 100" className="absolute inset-0 -rotate-90" aria-hidden="true">
            <circle cx="50" cy="50" r="42" fill="none" stroke="currentColor" strokeWidth="7" opacity=".22" />
            <circle
              ref={arc}
              cx="50"
              cy="50"
              r="42"
              fill="none"
              stroke="var(--rc-pop)"
              strokeWidth="9"
              strokeDasharray={CIRCLE}
              strokeDashoffset={CIRCLE}
            />
          </svg>
          <span ref={label} className="rc-big text-[2.7em] tabular-nums tracking-normal" aria-hidden="true">
            0
          </span>
        </button>
        <span className="max-w-[17em]">
          <span className="rc-line block" aria-live="polite">
            {t(state === "idle" ? "kickoff.hold" : state === "short" ? "kickoff.more" : "kickoff.holding")}
          </span>
          <span className="mt-[0.4em] block text-[0.95em] text-[var(--rc-soft)]">{t("player.keys")}</span>
        </span>
      </Enter>
    </Copy>
  );
}
