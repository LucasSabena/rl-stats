import { useCallback, useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { useStory } from "./context";
import { easeOut } from "./timing";

/** Text that comes up from behind an edge, one line per call. */
export function Rise({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  const { calm } = useStory();
  return (
    <span className={cn("rc-mask", className)}>
      <motion.span
        className="inline-block"
        initial={calm ? { opacity: 0 } : { y: "108%", rotate: 4 }}
        animate={calm ? { opacity: 1 } : { y: "0%", rotate: 0 }}
        transition={{ delay, type: "spring", stiffness: 210, damping: 24 }}
      >
        {children}
      </motion.span>
    </span>
  );
}

/** Everything that is not a title: it just arrives. */
export function Enter({
  children,
  delay = 0,
  className,
  style,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
  style?: CSSProperties;
}) {
  const { calm } = useStory();
  return (
    <motion.div
      className={className}
      style={style}
      initial={{ opacity: 0, y: calm ? 0 : "0.9em" }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay, duration: 0.45, ease: [0.2, 0.8, 0.2, 1] }}
    >
      {children}
    </motion.div>
  );
}

/** Counts up with the clock of the slide, so a pause freezes it too. */
export function Count({
  to,
  start = 0.3,
  seconds = 1.6,
  className,
}: {
  to: number;
  start?: number;
  seconds?: number;
  className?: string;
}) {
  const { clock, play } = useStory();
  const { i18n } = useTranslation();
  const element = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const format = new Intl.NumberFormat(i18n.language);
    const begin = clock.get();
    let last = -1;
    let ticks = 0;
    const write = (now: number) => {
      const value = Math.round(to * easeOut((now - begin - start) / seconds));
      if (value === last || !element.current) return;
      last = value;
      element.current.textContent = format.format(value);
      const step = Math.floor((now - begin) * 14);
      if (step > ticks && value > 0) {
        ticks = step;
        play("tick", { volume: 0.22, rate: 0.8 + (value / Math.max(to, 1)) * 0.7 });
      }
    };
    write(begin);
    return clock.on("change", write);
  }, [clock, to, start, seconds, i18n.language, play]);
  return (
    <>
      <span ref={element} aria-hidden="true" className={cn("tabular-nums", className)}>
        0
      </span>
      <span className="sr-only">{to}</span>
    </>
  );
}

/** Element stuck to a point of the 3D scene. */
export function Pin({
  name,
  children,
  className,
}: {
  name: string;
  children: ReactNode;
  className?: string;
}) {
  const { pin } = useStory();
  const attach = useCallback((element: HTMLDivElement | null) => pin(name, element), [pin, name]);
  return (
    <div
      ref={attach}
      className={cn("pointer-events-none absolute left-0 top-0 opacity-0 transition-opacity duration-200", className)}
    >
      {children}
    </div>
  );
}

/** Text column. It never catches the pointer: the scene is behind it. */
export function Copy({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("pointer-events-none absolute inset-0 flex flex-col px-[5em] pb-[6em] pt-[4.6em]", className)}>
      {children}
    </div>
  );
}
