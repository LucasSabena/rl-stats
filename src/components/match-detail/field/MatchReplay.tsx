import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Bomb,
  Box,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  Shield,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Square,
  Target,
  Trophy,
  type LucideIcon,
} from "lucide-react";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { useUIStore } from "@/stores/uiStore";
import { cn, formatDuration, formatSpeed } from "@/lib/utils";
import type { Goal } from "@/lib/types";
import { Playback } from "./playback";
import { TeamDot } from "./PlayerTable";
import { Timeline } from "./Timeline";
import { isSameAccount, listPlays, Sampler, type Moment, type MomentKind, type Track } from "./track";
import { View2D, type MatchView } from "./view2d";
import type { CameraMode, View3D } from "./view3d";

const ICONS: Record<MomentKind, LucideIcon> = {
  goal: Trophy,
  shot: Target,
  save: Shield,
  epicSave: ShieldCheck,
  assist: Trophy,
  demo: Bomb,
};
const SPEEDS = ["0.5", "1", "2", "4"];
const CAMERAS: CameraMode[] = ["tv", "chase", "free"];
/** A play is watched from this many seconds before it ends. */
const RUN_UP = 5;
const SKIP = 5;

interface MatchReplayProps {
  track: Track;
  goals: Goal[];
  localId?: string;
}

/** The match again, from above or in 3D. */
export function MatchReplay({ track, goals, localId }: MatchReplayProps) {
  const { t } = useTranslation("matchDetail");
  const isLight = track.touches !== null;
  const sampler = useMemo(() => new Sampler(track), [track]);
  const plays = useMemo(() => listPlays(track), [track]);

  const [mode, setMode] = useState<"2d" | "3d">("2d");
  // The 2D view reads its colors once: another theme is another view.
  const palette = useUIStore((state) => (mode === "2d" ? state.theme : null));
  const [camera, setCamera] = useState<CameraMode>("tv");
  const [isLoading, setIsLoading] = useState(false);
  const [has3d, setHas3d] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isUntouched, setIsUntouched] = useState(true);
  const [speed, setSpeed] = useState("1");
  const [selected, setSelected] = useState<number | null>(() => {
    const local = track.players.findIndex((player) => localId && isSameAccount(player.id, localId));
    return local === -1 ? null : local;
  });
  const [now, setNow] = useState<Now>({ blue: 0, orange: 0, goal: null, play: -1 });
  const [isFullscreen, setIsFullscreen] = useState(false);

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const view = useRef<MatchView | null>(null);

  const playback = useMemo(
    () =>
      new Playback(track.samples, track.hz, {
        end: () => setIsPlaying(false),
        frame: (at) => {
          const text = clockAt(sampler, at);
          if (clock.current && clock.current.textContent !== text) clock.current.textContent = text;
          if (input.current) {
            input.current.value = String(Math.round(at));
            input.current.setAttribute("aria-valuetext", text);
          }
          if (playhead.current) {
            playhead.current.style.transform = `translateX(${(at / (track.samples - 1)) * 100}%)`;
          }
          const [blue, orange] = sampler.scoreAt(at);
          const goal = sampler.celebration(at);
          const play = findPlay(plays, at, track.hz);
          setNow((before) =>
            before.blue === blue &&
            before.orange === orange &&
            before.goal === goal &&
            before.play === play
              ? before
              : { blue, orange, goal, play },
          );
        },
      }),
    [track, sampler, plays],
  );
  useEffect(() => () => playback.stop(), [playback]);

  // What draws the match lives on its own canvas: one cannot change its kind.
  const latest = useRef({ selected, camera });
  useEffect(() => {
    latest.current = { selected, camera };
  });
  const tagOf = useCallback((moment: Moment) => t(`field.tags.${moment.kind}`), [t]);
  useEffect(() => {
    const holder = stage.current;
    if (!holder) return;
    const canvas = document.createElement("canvas");
    canvas.className = "absolute inset-0 h-full w-full";
    holder.prepend(canvas);
    let created: MatchView | null = null;
    let isGone = false;

    const fit = () => {
      created?.resize(holder.clientWidth, holder.clientHeight, window.devicePixelRatio || 1);
      playback.refresh();
    };
    const start = (made: MatchView) => {
      created = view.current = made;
      made.select(latest.current.selected);
      fit();
      playback.show(made);
    };
    if (mode === "2d") {
      start(new View2D(canvas, sampler, tagOf));
    } else {
      setIsLoading(true);
      import("./view3d")
        .then(({ View3D }) => View3D.create(canvas, sampler, () => playback.refresh()))
        .then((made) => {
          if (isGone) return made.dispose();
          made.look(latest.current.camera);
          start(made);
          setIsLoading(false);
        })
        .catch(() => {
          if (isGone) return;
          setIsLoading(false);
          setHas3d(false);
          setMode("2d");
        });
    }

    const size = new ResizeObserver(fit);
    size.observe(holder);
    const sight = new IntersectionObserver(([entry]) => playback.setVisible(entry.isIntersecting));
    sight.observe(holder);
    return () => {
      isGone = true;
      size.disconnect();
      sight.disconnect();
      view.current = null;
      playback.show(null);
      playback.stop();
      created?.dispose();
      canvas.remove();
    };
  }, [mode, sampler, playback, tagOf, palette]);

  useEffect(() => {
    view.current?.select(selected);
    if (mode === "3d") (view.current as View3D | null)?.look(camera);
    playback.refresh();
  }, [selected, camera, mode, playback]);

  useEffect(() => {
    playback.speed = Number(speed);
  }, [playback, speed]);

  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const setPlaying = useCallback(
    (playing: boolean) => {
      setIsPlaying(playing);
      setIsUntouched(false);
      playback.setPlaying(playing);
    },
    [playback],
  );
  const seek = useCallback(
    (at: number) => {
      setIsUntouched(false);
      playback.seek(at);
    },
    [playback],
  );
  const watch = (play: Moment) => {
    const [first] = sampler.roundAt(play.at);
    seek(Math.max(first, play.at - RUN_UP * track.hz));
    setPlaying(true);
  };
  const toGoal = (step: -1 | 1) => {
    // From where a play starts, or going back would stay on the same goal.
    const at = playback.time + (RUN_UP + 1) * track.hz * (step === 1 ? 1 : -1);
    const next =
      step === 1
        ? sampler.goals.find((goal) => goal.at > at)
        : sampler.goals.filter((goal) => goal.at - 1 < playback.time - 1.5 * track.hz).at(-1);
    if (next) watch(next);
    else if (step === -1) seek(0);
  };
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else root.current?.requestFullscreen().catch(() => {});
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "ArrowLeft") seek(playback.time - SKIP * track.hz);
    else if (event.key === "ArrowRight") seek(playback.time + SKIP * track.hz);
    else if (event.key === " " && !(event.target instanceof HTMLButtonElement)) {
      setPlaying(!isPlaying);
    } else if (event.key.toLowerCase() === "f") toggleFullscreen();
    else return;
    event.preventDefault();
  };

  const goal = now.goal && goals[sampler.goals.indexOf(now.goal)];
  const button =
    "flex h-8 w-8 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary";

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]" onKeyDown={onKeyDown}>
      <div
        ref={root}
        className={cn(
          "flex min-w-0 flex-col gap-3",
          isFullscreen && "h-screen bg-bg-surface p-4",
        )}
      >
        <div className="flex items-center justify-between gap-3">
          <SegmentedControl
            size="sm"
            aria-label={t("field.replay.view")}
            value={mode}
            onChange={setMode}
            options={[
              { value: "2d", label: "2D", icon: <Square size={12} /> },
              { value: "3d", label: "3D", icon: <Box size={12} />, disabled: !has3d },
            ]}
          />
          <div className="tabular flex items-center gap-3 text-lg font-semibold">
            <span className="min-w-8 rounded-md bg-team-blue-bg px-2 text-center text-team-blue">
              {now.blue}
            </span>
            <span ref={clock} className="min-w-14 text-center text-sm text-text-primary">
              {clockAt(sampler, 0)}
            </span>
            <span className="min-w-8 rounded-md bg-team-orange-bg px-2 text-center text-team-orange">
              {now.orange}
            </span>
          </div>
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={t(isFullscreen ? "field.replay.exitFullscreen" : "field.replay.fullscreen")}
            className={button}
          >
            {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
          </button>
        </div>

        <div
          ref={stage}
          onClick={() => !(mode === "3d" && camera === "free") && setPlaying(!isPlaying)}
          className={cn(
            "relative overflow-hidden rounded-lg",
            isFullscreen ? "min-h-0 flex-1" : "aspect-[3/2]",
            mode === "3d" ? "bg-[#0a0f16]" : "bg-transparent",
          )}
        >
          {isUntouched && !isLoading && (
            <button
              type="button"
              aria-label={t("field.replay.play")}
              className="absolute top-1/2 left-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-accent-primary/90 text-accent-primary-fg shadow-lg transition-transform hover:scale-105"
            >
              <Play size={26} className="translate-x-0.5" fill="currentColor" />
            </button>
          )}
          {isLoading && (
            <div className="absolute inset-0 flex items-center justify-center text-white/70">
              <Loader2 size={28} className="animate-spin" aria-label={t("field.replay.loading")} />
            </div>
          )}
          {now.goal && (
            <div
              key={now.goal.at}
              className="pointer-events-none absolute inset-x-0 top-[12%] flex justify-center motion-safe:animate-[score-pop_0.4s_ease-out]"
            >
              <p
                className={cn(
                  "rounded-lg px-5 py-2.5 text-center text-white shadow-lg",
                  now.goal.team === 0 ? "bg-[#1557d0]" : "bg-[#c2520a]",
                )}
              >
                <span className="block text-lg leading-tight font-bold">
                  {t("fieldMap.goalBy", { name: nameOf(track, now.goal) })}
                </span>
                {goal && goal.ballSpeed > 0 && (
                  <span className="tabular text-xs">{formatSpeed(goal.ballSpeed)}</span>
                )}
              </p>
            </div>
          )}
        </div>

        <Timeline
          track={track}
          goals={sampler.goals}
          onSeek={seek}
          input={input}
          playhead={playhead}
        />

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              className={button}
              onClick={() => toGoal(-1)}
              aria-label={t("field.replay.previousGoal")}
            >
              <SkipBack size={16} />
            </button>
            <button
              type="button"
              className={cn(button, "bg-bg-panel text-text-primary")}
              onClick={() => setPlaying(!isPlaying)}
              aria-label={t(isPlaying ? "field.replay.pause" : "field.replay.play")}
            >
              {isPlaying ? <Pause size={16} /> : <Play size={16} />}
            </button>
            <button
              type="button"
              className={button}
              onClick={() => toGoal(1)}
              aria-label={t("field.replay.nextGoal")}
            >
              <SkipForward size={16} />
            </button>
            <SegmentedControl
              size="sm"
              className="ml-2"
              aria-label={t("field.replay.speed")}
              value={speed}
              onChange={setSpeed}
              options={SPEEDS.map((value) => ({ value, label: `${value}×` }))}
            />
          </div>
          {mode === "3d" && (
            <SegmentedControl
              size="sm"
              aria-label={t("field.replay.camera")}
              value={camera}
              onChange={(next) => {
                setCamera(next);
                if (next === "chase" && selected === null) setSelected(0);
              }}
              options={CAMERAS.filter((value) => value !== "chase" || !isLight).map((value) => ({
                value,
                label: t(`field.replay.cameras.${value}`),
              }))}
            />
          )}
        </div>

        {track.players.length > 0 && (
          <div
            role="group"
            aria-label={t("field.replay.follow")}
            className="flex flex-wrap items-center gap-1.5"
          >
            {track.players
              .map((player, index) => ({ ...player, index }))
              .sort((a, b) => a.team - b.team)
              .map(({ id, name, team, index }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={index === selected}
                  onClick={() => {
                    const isOff = index === selected && camera !== "chase";
                    setSelected(isOff ? null : index);
                  }}
                  className={cn(
                    "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors",
                    index === selected
                      ? "border-accent-primary bg-accent-primary-muted text-text-primary"
                      : "border-border-subtle text-text-secondary hover:bg-bg-hover",
                  )}
                >
                  <TeamDot team={team} />
                  <span className="max-w-32 truncate">{name}</span>
                </button>
              ))}
          </div>
        )}
      </div>

      <PlayList track={track} sampler={sampler} plays={plays} active={now.play} onWatch={watch} />
    </div>
  );
}

interface Now {
  blue: number;
  orange: number;
  goal: Moment | null;
  play: number;
}

interface PlayListProps {
  track: Track;
  sampler: Sampler;
  plays: Moment[];
  active: number;
  onWatch: (play: Moment) => void;
}

function PlayList({ track, sampler, plays, active, onWatch }: PlayListProps) {
  const { t } = useTranslation("matchDetail");
  const [filter, setFilter] = useState<"goals" | "all">(sampler.goals.length > 0 ? "goals" : "all");
  const list = useRef<HTMLUListElement>(null);

  // Only the list scrolls: the page stays where it is.
  useEffect(() => {
    const box = list.current;
    const item = box?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!box || !item) return;
    const top = item.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top + item.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = top - box.clientHeight / 2;
    }
  }, [active]);

  if (plays.length === 0) return null;
  return (
    <div className="relative min-h-0">
      <div className="flex max-h-72 flex-col lg:absolute lg:inset-0 lg:max-h-none">
        <SegmentedControl
          size="sm"
          className="mb-2 self-start"
          aria-label={t("field.replay.plays")}
          value={filter}
          onChange={setFilter}
          options={[
            { value: "goals", label: t("field.replay.goals") },
            { value: "all", label: t("field.replay.all") },
          ]}
        />
        <ul ref={list} className="min-h-0 flex-1 overflow-y-auto pr-1">
          {plays.map((play, index) => {
            if (filter === "goals" && play.kind !== "goal") return null;
            const Icon = ICONS[play.kind];
            const score = play.kind === "goal" ? sampler.scoreAt(play.at) : null;
            return (
              <li key={`${play.kind}-${play.at}-${index}`}>
                <button
                  type="button"
                  aria-current={index === active}
                  onClick={() => onWatch(play)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-bg-hover",
                    index === active && "bg-accent-primary-muted",
                  )}
                >
                  <Icon
                    size={14}
                    aria-hidden="true"
                    className={cn(
                      "shrink-0",
                      play.team === 0 ? "text-team-blue" : "text-team-orange",
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-text-primary">
                      {nameOf(track, play)}
                    </span>
                    <span className="block text-[11px] text-text-tertiary">
                      {t(`field.moments.${play.kind}`)}
                      {score && ` · ${score.join("-")}`}
                    </span>
                  </span>
                  <span className="tabular text-[11px] text-text-tertiary">
                    {clockAt(sampler, play.at)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function nameOf(track: Track, { player, name }: Moment): string {
  return (player === null ? name : track.players[player].name) ?? "—";
}

/** Left on the clock, or how long overtime has been going. */
function clockAt(sampler: Sampler, t: number): string {
  const { track } = sampler;
  if (track.overtime !== null && sampler.isOvertime(t)) {
    return `+${formatDuration(Math.floor((t - track.overtime) / track.hz))}`;
  }
  return formatDuration(track.clock[sampler.index(t)]);
}

/** The play going on: from its run-up until a moment after. */
function findPlay(plays: Moment[], t: number, hz: number): number {
  return plays.findIndex((play) => t >= play.at - RUN_UP * hz && t <= play.at + 2 * hz);
}
