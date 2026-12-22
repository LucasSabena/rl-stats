import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { MotionValue } from "motion/react";
import type { YearRecap } from "@/lib/api";
import type { Effect } from "./audio";
import type { Palette } from "./look";

export type QuizId = "goals" | "arenas";

export interface StoryApi {
  recap: YearRecap;
  palette: Palette;
  /** Seconds since this slide appeared. It stops while the story is paused. */
  clock: MotionValue<number>;
  /** False without WebGL: whatever the scene would tell has to be written. */
  hasStage: boolean;
  calm: boolean;
  quiz: Partial<Record<QuizId, boolean>>;
  answer: (id: QuizId, right: boolean) => void;
  /** The player did what this slide was waiting for: the countdown starts. */
  release: () => void;
  next: () => void;
  restart: () => void;
  share: () => void;
  openMatch: (id: number) => void;
  close: () => void;
  play: (effect: Effect, options?: { volume?: number; rate?: number }) => void;
  setBoost: (level: number) => void;
  signal: (name: string, value?: number) => void;
  pin: (name: string, element: HTMLElement | null) => void;
  /** What the scene reports, latest value first; returns the unsubscribe. */
  listen: (name: string, listener: (value: unknown) => void) => () => void;
  /** Takes over "next" and press-and-hold while the slide needs them. */
  claim: (handlers: { next?: () => void; hold?: (down: boolean) => void }) => () => void;
}

export const StoryContext = createContext<StoryApi | null>(null);

export function useStory(): StoryApi {
  const story = useContext(StoryContext);
  if (!story) throw new Error("Slides only live inside the recap player");
  return story;
}

export function useNews<T>(name: string): T | null {
  const { listen } = useStory();
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => listen(name, (next) => setValue(next as T | null)), [listen, name]);
  return value;
}

export function useClaim(handlers: { next?: () => void; hold?: (down: boolean) => void }, active = true) {
  const { claim } = useStory();
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  const { next, hold } = handlers;
  const [hasNext, hasHold] = [next !== undefined, hold !== undefined];
  useEffect(() => {
    if (!active) return;
    return claim({
      next: hasNext ? () => latest.current.next?.() : undefined,
      hold: hasHold ? (down) => latest.current.hold?.(down) : undefined,
    });
  }, [claim, active, hasNext, hasHold]);
}

/**
 * True once the clock of the slide passes a moment. Starts as false without
 * looking: on the first render the clock still has the time of the slide before.
 */
export function useAfter(seconds: number): boolean {
  const { clock } = useStory();
  const [passed, setPassed] = useState(false);
  useEffect(() => {
    if (passed) return;
    return clock.on("change", (now) => {
      if (now >= seconds) setPassed(true);
    });
  }, [clock, seconds, passed]);
  return passed;
}
