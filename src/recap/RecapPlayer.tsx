import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useMotionValue, useReducedMotion } from "motion/react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { ChevronLeft, ChevronRight, Pause, Play, Volume2, VolumeX, X } from "lucide-react";
import { ShareModal } from "@/components/share/ShareModal";
import type { YearRecap } from "@/lib/api";
import { Soundtrack } from "./audio";
import { StoryContext, type QuizId, type StoryApi } from "./context";
import { LOOKS, type Palette } from "./look";
import { useYearCard } from "./useYearCard";
import { Final, Match } from "./slides/ending";
import { Kickoff } from "./slides/Kickoff";
import { Calendar, Mmr, Streak, Time } from "./slides/numbers";
import { Mates, Mood, Seasons } from "./slides/people";
import { Arenas, Goals, Style } from "./slides/quizzes";
import { Stage } from "./stage/Stage";
import { buildStory, type SlideId } from "./story";
import "./recap.css";

const SLIDES: Record<SlideId, ComponentType> = {
  kickoff: Kickoff,
  time: Time,
  calendar: Calendar,
  seasons: Seasons,
  goals: Goals,
  style: Style,
  mates: Mates,
  arenas: Arenas,
  streak: Streak,
  mmr: Mmr,
  mood: Mood,
  match: Match,
  final: Final,
};

/** These do not count down until the player did something. */
const WAITING: ReadonlySet<SlideId> = new Set(["kickoff", "goals", "style", "arenas"]);
const MUTE_KEY = "rl-recap-muted";
const HOLD_MS = 280;

type Wipe = { from: number; palette: Palette };

interface RecapPlayerProps {
  recap: YearRecap;
  /** Slide to start from. */
  at?: number;
  onClose: () => void;
}

/** The year as a full-screen story: one scene, thirteen acts, one soundtrack. */
export function RecapPlayer({ recap, at = 0, onClose }: RecapPlayerProps) {
  const { t } = useTranslation("recap");
  const navigate = useNavigate();
  const calm = useReducedMotion() ?? false;
  const story = useMemo(() => buildStory(recap), [recap]);
  const card = useYearCard(recap);

  const [index, setIndex] = useState(() => Math.min(Math.max(at, 0), story.length - 1));
  const [run, setRun] = useState(0);
  const [stageState, setStageState] = useState<"loading" | "ready" | "missing">("loading");
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(() => localStorage.getItem(MUTE_KEY) === "1");
  const [waiting, setWaiting] = useState(true);
  const [quiz, setQuiz] = useState<Partial<Record<QuizId, boolean>>>({});
  const [sharing, setSharing] = useState(false);

  const id = story[index];
  const look = LOOKS[id];
  const clock = useMotionValue(0);
  if (import.meta.env.DEV) Object.assign(window, { __rlClock: clock });
  // State, not a ref: the portal mounts its content one render later.
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  const stripes = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);
  const [sound] = useState(() => new Soundtrack());
  const pins = useRef(new Map<string, HTMLElement>());
  const news = useRef(new Map<string, { value: unknown; listeners: Set<(value: unknown) => void> }>());
  const claims = useRef<{ next?: () => void; hold?: (down: boolean) => void }>({});
  /** Clock reading the countdown runs from; null while nothing counts. */
  const countFrom = useRef<number | null>(null);
  const wiping = useRef(false);
  const holding = useRef(false);

  const ready = stageState !== "loading";
  const frozen = paused || sharing;

  // ── Scene ────────────────────────────────────────────────────────────────
  const tell = useCallback((name: string, value: unknown) => {
    const topic = news.current.get(name);
    if (!topic || Object.is(topic.value, value)) return;
    topic.value = value;
    for (const listener of topic.listeners) listener(value);
  }, []);

  useEffect(() => {
    if (!canvas) return;
    let gone = false;
    Stage.create(canvas, { play: (effect, options) => sound.play(effect, options), tell }, calm)
      .then((created) => {
        if (gone) {
          created.dispose();
          return;
        }
        stage.current = created;
        // The first act already needs to know the shape of the screen.
        created.resize(canvas.clientWidth, canvas.clientHeight, window.devicePixelRatio);
        for (const [name, pin] of pins.current) created.attach(name, pin);
        setStageState("ready");
      })
      .catch((error: unknown) => {
        console.warn("[recap] no 3D scene", error);
        if (!gone) setStageState("missing");
      });
    return () => {
      gone = true;
      stage.current?.dispose();
      stage.current = null;
    };
  }, [canvas, sound, tell, calm]);

  useEffect(() => {
    const element = root.current;
    if (!element || stageState !== "ready") return;
    const fit = () =>
      stage.current?.resize(element.clientWidth, element.clientHeight, window.devicePixelRatio);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [stageState]);

  // Before paint, so that a slide never shows up over the previous scene.
  useLayoutEffect(() => {
    clock.set(0);
    countFrom.current = null;
    for (const topic of news.current.values()) topic.value = null;
    setWaiting(WAITING.has(id));
    if (!WAITING.has(id) && LOOKS[id].seconds > 0) countFrom.current = 0;
    if (stageState === "ready") stage.current?.show(id, LOOKS[id].palette, recap);
  }, [id, run, stageState, recap, clock]);

  // ── Sound ────────────────────────────────────────────────────────────────
  useEffect(() => {
    void sound.start();
    // Opened by itself there was no click yet, and without one there is no audio.
    const wake = () => void sound.start();
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    const visibility = () => sound.setPaused(document.hidden);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
      document.removeEventListener("visibilitychange", visibility);
      sound.dispose();
    };
  }, [sound]);
  useEffect(() => sound.setMix(look.mix), [sound, look]);
  useEffect(() => {
    sound.setTension(frozen || (waiting && id !== "kickoff"));
  }, [sound, frozen, waiting, id]);
  useEffect(() => {
    sound.setMuted(muted);
    localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  }, [sound, muted]);

  // ── Moving around ────────────────────────────────────────────────────────
  const sweep = useCallback(
    (swap: () => void, forward: boolean, { palette }: Wipe) => {
      const bars = stripes.current ? [...stripes.current.children] : [];
      if (calm || bars.length === 0) {
        swap();
        return;
      }
      wiping.current = true;
      sound.play("whoosh", { volume: 0.55, rate: forward ? 1 : 0.85 });
      const side = forward ? 1 : -1;
      [palette.pop, "#ffffff", palette.sky].forEach((color, i) => {
        const element = bars[i] as HTMLElement;
        element.style.background = color;
        element.animate(
          [
            { transform: `translateX(${side * 135}%) skewX(-16deg)`, easing: "cubic-bezier(.5,0,.2,1)" },
            { transform: "translateX(0) skewX(-16deg)", offset: 0.46, easing: "linear" },
            { transform: "translateX(0) skewX(-16deg)", offset: 0.56, easing: "cubic-bezier(.7,0,.4,1)" },
            { transform: `translateX(${side * -135}%) skewX(-16deg)` },
          ],
          { duration: 860, delay: i * 55, fill: "both" },
        );
      });
      window.setTimeout(swap, 480);
      window.setTimeout(() => {
        wiping.current = false;
      }, 620);
    },
    [calm, sound],
  );

  const go = useCallback(
    (target: number) => {
      if (wiping.current || target < 0 || target >= story.length) return;
      sweep(
        () => {
          setIndex(target);
          setRun((current) => current + 1);
          setPaused(false);
        },
        target > index,
        { from: index, palette: LOOKS[story[target]].palette },
      );
    },
    [index, story, sweep],
  );

  const next = useCallback(() => {
    if (claims.current.next) claims.current.next();
    else go(index + 1);
  }, [go, index]);
  const previous = useCallback(() => go(index - 1), [go, index]);

  // ── What the slides can do ───────────────────────────────────────────────
  const goRef = useRef(go);
  useEffect(() => {
    goRef.current = go;
  });
  const indexRef = useRef(index);
  useEffect(() => {
    indexRef.current = index;
  });
  const actions = useMemo(
    () => ({
      answer: (name: QuizId, right: boolean) => setQuiz((current) => ({ ...current, [name]: right })),
      release: () => {
        countFrom.current = clock.get();
        setWaiting(false);
      },
      next: () => goRef.current(indexRef.current + 1),
      restart: () => {
        setQuiz({});
        goRef.current(0);
      },
      share: () => setSharing(true),
      close: onClose,
      openMatch: (match: number) => {
        onClose();
        navigate(`/history/${match}`);
      },
      play: ((effect, options) => sound.play(effect, options)) as StoryApi["play"],
      setBoost: (level: number) => sound.setBoost(level),
      signal: (name: string, value = 1) => stage.current?.signal(name, value),
      pin: (name: string, element: HTMLElement | null) => {
        if (element) pins.current.set(name, element);
        else pins.current.delete(name);
        stage.current?.attach(name, element);
      },
      listen: (name: string, listener: (value: unknown) => void) => {
        let topic = news.current.get(name);
        if (!topic) {
          topic = { value: null, listeners: new Set() };
          news.current.set(name, topic);
        }
        const { listeners } = topic;
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      claim: (handlers: { next?: () => void; hold?: (down: boolean) => void }) => {
        claims.current = handlers;
        return () => {
          if (claims.current === handlers) claims.current = {};
        };
      },
    }),
    [clock, navigate, onClose, sound],
  );
  const api = useMemo<StoryApi>(
    () => ({ ...actions, recap, palette: look.palette, clock, calm, quiz, hasStage: stageState === "ready" }),
    [actions, recap, look, clock, calm, quiz, stageState],
  );

  // ── The loop ─────────────────────────────────────────────────────────────
  const loop = useRef({ frozen, sharing, seconds: look.seconds, next: () => {} });
  useEffect(() => {
    loop.current = { frozen, sharing, seconds: look.seconds, next: () => go(index + 1) };
  });
  useEffect(() => {
    if (!ready) return;
    let frame = 0;
    let last = performance.now();
    let pads: boolean[] = [];

    const pollGamepad = () => {
      const pad = navigator.getGamepads?.().find((candidate) => candidate?.connected);
      if (!pad) return;
      const pressed = pad.buttons.map((button) => button.pressed);
      const changed = (button: number) => pressed[button] !== (pads[button] ?? pressed[button]);
      const hit = (button: number) => changed(button) && pressed[button];
      if (changed(0) || changed(7)) {
        const button = changed(0) ? 0 : 7;
        commands.current.accept(Boolean(pressed[button]));
      }
      if (hit(1)) commands.current.previous();
      if (hit(14)) commands.current.side(-1);
      if (hit(15)) commands.current.side(1);
      if (hit(4)) commands.current.previous();
      if (hit(5)) commands.current.next();
      if (hit(9)) commands.current.pause();
      pads = pressed;
    };

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      // The first frame can carry a time from before the loop started.
      const elapsed = Math.max(0, (now - last) / 1000);
      const dt = Math.min(0.1, elapsed);
      last = now;
      // The share dialog is in front: leave it the pad and the whole PC.
      if (loop.current.sharing) return;
      pollGamepad();
      const { frozen: stopped, seconds, next: advance } = loop.current;
      const still = stopped || holding.current;
      const step = still ? 0 : dt;
      if (!still) clock.set(clock.get() + dt);
      stage.current?.frame(elapsed, step, clock.get(), still ? 0 : sound.pulse());

      const from = countFrom.current;
      const done = from === null || seconds === 0 ? 0 : (clock.get() - from) / seconds;
      if (bar.current) bar.current.style.transform = `scaleX(${Math.min(1, done)})`;
      if (done >= 1 && !wiping.current) {
        countFrom.current = null;
        advance();
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [ready, clock, sound]);

  // ── Keyboard, gamepad and pointer end up in the same few commands ────────
  const focusChoice = useCallback((direction: number): boolean => {
    const choices = [...(root.current?.querySelectorAll<HTMLElement>("[data-choice]") ?? [])];
    if (choices.length < 2 || !WAITING.has(story[indexRef.current])) return false;
    const current = choices.indexOf(document.activeElement as HTMLElement);
    const target = current < 0 ? (direction > 0 ? 0 : choices.length - 1) : current + direction;
    choices[(target + choices.length) % choices.length].focus();
    return true;
  }, [story]);

  const live = {
    next,
    previous,
    side: (direction: number) => {
      if (waiting && focusChoice(direction)) return;
      if (direction > 0) next();
      else previous();
    },
    pause: () => !waiting && setPaused((value) => !value),
    accept: (down: boolean) => {
      if (claims.current.hold) {
        claims.current.hold(down);
        return;
      }
      if (!down) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.matches("[data-choice]")) active.click();
      else next();
    },
  };
  const commands = useRef(live);
  useEffect(() => {
    commands.current = live;
  });

  useEffect(() => {
    if (sharing) return;
    const inControl = (target: EventTarget | null) =>
      target instanceof HTMLElement && target.closest("button, a, input") !== null;
    const down = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const { hold } = claims.current;
      if ((event.key === " " || event.key === "Enter") && hold) {
        event.preventDefault();
        if (!event.repeat) hold(true);
        return;
      }
      if (event.key === "ArrowRight") commands.current.side(1);
      else if (event.key === "ArrowLeft") commands.current.side(-1);
      else if (event.key.toLowerCase() === "m") setMuted((value) => !value);
      else if (/^[1-9]$/.test(event.key)) {
        root.current?.querySelectorAll<HTMLElement>("[data-choice]")[Number(event.key) - 1]?.click();
      } else if (event.key === " " && !inControl(event.target)) commands.current.pause();
      else if (event.key === "Enter" && !inControl(event.target)) commands.current.next();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    const up = (event: KeyboardEvent) => {
      if (event.key === " " || event.key === "Enter") claims.current.hold?.(false);
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
    };
  }, [sharing]);

  const press = useRef<{ x: number; y: number; at: number; moved: boolean; timer: number } | null>(null);
  const release = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
    if (holding.current) {
      holding.current = false;
      sound.setTension(false);
    }
  };
  const place = (event: React.PointerEvent) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    stage.current?.point(
      ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
      1 - ((event.clientY - bounds.top) / bounds.height) * 2,
    );
  };

  const { palette } = look;
  const style = {
    "--rc-sky": palette.sky,
    "--rc-floor": palette.floor,
    "--rc-ink": palette.ink,
    "--rc-soft": palette.soft,
    "--rc-pop": palette.pop,
    "--rc-pop-ink": palette.popInk,
  } as CSSProperties;
  const Slide = SLIDES[id];

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Content
          ref={root}
          aria-describedby={undefined}
          style={style}
          className="rc fixed inset-0 z-[65] overflow-hidden outline-none"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            root.current?.focus();
          }}
          onEscapeKeyDown={(event) => sharing && event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          onPointerMove={(event) => {
            place(event);
            const start = press.current;
            if (!start) return;
            const dx = event.clientX - start.x;
            if (!start.moved && Math.hypot(dx, event.clientY - start.y) < 6) return;
            start.moved = true;
            window.clearTimeout(start.timer);
            stage.current?.drag(event.movementX);
          }}
          onPointerLeave={() => {
            stage.current?.leave();
            release();
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
            place(event);
            if (claims.current.hold) {
              claims.current.hold(true);
              return;
            }
            press.current = {
              x: event.clientX,
              y: event.clientY,
              at: performance.now(),
              moved: false,
              // A finger resting on the screen stops the story, like anywhere else.
              timer: window.setTimeout(() => {
                holding.current = true;
                sound.setTension(true);
              }, HOLD_MS),
            };
          }}
          onPointerUp={() => {
            claims.current.hold?.(false);
            const start = press.current;
            const tap = start && !start.moved && !holding.current;
            release();
            if (tap) stage.current?.tap();
          }}
          onPointerCancel={release}
        >
          <Dialog.Title className="sr-only">{t("player.label", { year: recap.year })}</Dialog.Title>
          <canvas ref={setCanvas} aria-hidden="true" className="absolute inset-0 h-full w-full touch-none" />

          <StoryContext.Provider value={api}>
            {ready ? (
              <div key={`${id}-${run}`} className="absolute inset-0">
                <Slide />
              </div>
            ) : (
              <p className="absolute inset-0 grid place-items-center text-[1.3em]" role="status">
                {t("player.loading")}
              </p>
            )}
          </StoryContext.Provider>

          <div
            className="absolute inset-x-[1.6em] top-[1.3em] flex gap-[0.4em]"
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={story.length}
            aria-valuenow={index + 1}
            aria-valuetext={t("player.progress", { current: index + 1, total: story.length })}
          >
            {story.map((slide, position) => (
              <span
                key={slide}
                className="h-[0.36em] flex-1 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--rc-ink)_24%,transparent)]"
              >
                <span
                  ref={position === index ? bar : undefined}
                  key={position === index ? "live" : "still"}
                  className="block h-full origin-left rounded-full bg-[var(--rc-ink)]"
                  style={{ transform: `scaleX(${position < index ? 1 : 0})` }}
                />
              </span>
            ))}
          </div>

          <div className="absolute right-[1.6em] top-[2.6em] flex gap-[0.5em]">
            {!waiting && look.seconds > 0 && (
              <button
                type="button"
                className="rc-round"
                aria-label={t(paused ? "player.resume" : "player.pause")}
                onClick={() => setPaused(!paused)}
              >
                {paused ? <Play className="h-[1.2em] w-[1.2em]" /> : <Pause className="h-[1.2em] w-[1.2em]" />}
              </button>
            )}
            <button
              type="button"
              className="rc-round"
              aria-label={t(muted ? "player.unmute" : "player.mute")}
              onClick={() => setMuted(!muted)}
            >
              {muted ? <VolumeX className="h-[1.2em] w-[1.2em]" /> : <Volume2 className="h-[1.2em] w-[1.2em]" />}
            </button>
            <button type="button" className="rc-round" aria-label={t("player.close")} onClick={onClose}>
              <X className="h-[1.3em] w-[1.3em]" />
            </button>
          </div>

          <div className="absolute bottom-[1.6em] right-[1.6em] flex gap-[0.5em]">
            {index > 0 && (
              <button type="button" className="rc-round" aria-label={t("player.previous")} onClick={previous}>
                <ChevronLeft className="h-[1.5em] w-[1.5em]" />
              </button>
            )}
            {index < story.length - 1 && (
              <button type="button" className="rc-round" aria-label={t("player.next")} onClick={next}>
                <ChevronRight className="h-[1.5em] w-[1.5em]" />
              </button>
            )}
          </div>

          <div ref={stripes} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
            {[0, 1, 2].map((stripe) => (
              <span
                key={stripe}
                className="absolute -inset-x-[22%] inset-y-0"
                style={{ transform: "translateX(135%) skewX(-16deg)" }}
              />
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
      <ShareModal isOpen={sharing} onClose={() => setSharing(false)} card={sharing ? card : null} />
    </Dialog.Root>
  );
}
