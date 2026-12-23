import { memo } from "react";
import { useLiveStore } from "@/stores/liveStore";
import { cn, formatDateTime } from "@/lib/utils";
import type { RlEvent, RlEventType } from "@/lib/types";
import { Goal, Swords, CircleDot, Timer, Pause, Play, RotateCcw, FastForward, Clock, PanelTop } from "lucide-react";
import { useTranslation } from "react-i18next";

const eventIcons: Record<RlEventType, typeof Goal> = {
  UpdateState: CircleDot,
  BallHit: CircleDot,
  GoalScored: Goal,
  CrossbarHit: PanelTop,
  StatfeedEvent: Swords,
  MatchCreated: CircleDot,
  MatchEnded: CircleDot,
  GoalReplayStart: RotateCcw,
  GoalReplayEnd: FastForward,
  PlayerJoined: CircleDot,
  PlayerLeft: CircleDot,
  CountdownBegin: Timer,
  MatchPaused: Pause,
  MatchUnpaused: Play,
  ClockUpdatedSeconds: Clock,
  RoundStarted: Play,
};

const eventTranslationKeys: Record<RlEventType, string> = {
  UpdateState: "live:events.UpdateState",
  BallHit: "live:events.BallHit",
  GoalScored: "live:events.GoalScored",
  CrossbarHit: "live:events.CrossbarHit",
  StatfeedEvent: "live:events.StatfeedEvent",
  MatchCreated: "live:events.MatchCreated",
  MatchEnded: "live:events.MatchEnded",
  GoalReplayStart: "live:events.GoalReplayStart",
  GoalReplayEnd: "live:events.GoalReplayEnd",
  PlayerJoined: "live:events.PlayerJoined",
  PlayerLeft: "live:events.PlayerLeft",
  CountdownBegin: "live:events.CountdownBegin",
  MatchPaused: "live:events.MatchPaused",
  MatchUnpaused: "live:events.MatchUnpaused",
  ClockUpdatedSeconds: "live:events.ClockUpdatedSeconds",
  RoundStarted: "live:events.RoundStarted",
};

const eventColors: Record<RlEventType, string> = {
  UpdateState: "text-text-tertiary",
  BallHit: "text-text-tertiary",
  GoalScored: "text-accent-secondary",
  CrossbarHit: "text-accent-warning",
  StatfeedEvent: "text-accent-purple",
  MatchCreated: "text-accent-info",
  MatchEnded: "text-accent-warning",
  GoalReplayStart: "text-text-tertiary",
  GoalReplayEnd: "text-text-tertiary",
  PlayerJoined: "text-text-tertiary",
  PlayerLeft: "text-text-tertiary",
  CountdownBegin: "text-accent-info",
  MatchPaused: "text-accent-warning",
  MatchUnpaused: "text-accent-success",
  ClockUpdatedSeconds: "text-text-tertiary",
  RoundStarted: "text-accent-info",
};

export const EventFeed = memo(function EventFeed() {
  const events = useLiveStore((state) => state.events);
  const { t } = useTranslation(["live", "common"]);

  return (
    <section className="overflow-hidden rounded-lg border border-border-subtle bg-bg-surface">
      <header className="flex items-center justify-between border-b border-border-subtle px-4 py-2">
        <h3 className="micro-label">{t("live:events.title")}</h3>
        {events.length > 0 && (
          <span className="font-mono text-[10px] text-text-muted">{events.length}</span>
        )}
      </header>
      <div className="h-28 overflow-y-auto">
        {events.length === 0 ? (
          <p className="px-4 py-6 text-center text-[11px] text-text-tertiary">
            {t("live:events.empty")}
          </p>
        ) : (
          <div className="divide-y divide-border-subtle/50">
            {events.slice(0, 50).map((event) => (
              <EventItem key={event.id} event={event} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
});

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

/** Human-readable detail for events that carry a payload. */
function eventDetail(event: RlEvent, t: (key: string) => string): string | null {
  const data = event.data ?? {};
  switch (event.type) {
    case "GoalScored": {
      const scorer =
        typeof data.scorerName === "string" ? data.scorerName : null;
      const assister =
        typeof data.assisterName === "string" ? data.assisterName : null;
      if (scorer && assister) {
        return t("live:events.detail.goalWithAssist")
          .replace("{{scorer}}", scorer)
          .replace("{{assister}}", assister);
      }
      return scorer;
    }
    case "StatfeedEvent": {
      const label =
        typeof data.eventName === "string"
          ? t(`live:statfeed.${data.eventName}`)
          : null;
      const target =
        typeof data.mainTargetName === "string" ? data.mainTargetName : null;
      if (label && label !== `live:statfeed.${String(data.eventName)}`) {
        return target ? `${label} · ${target}` : label;
      }
      return target;
    }
    case "CrossbarHit":
      return typeof data.playerName === "string" ? data.playerName || null : null;
    case "ClockUpdatedSeconds":
      return typeof data.time === "number" ? formatClock(data.time) : null;
    case "MatchEnded": {
      const winner = data.winnerTeamNum;
      if (winner === 0) return t("live:teams.blue");
      if (winner === 1) return t("live:teams.orange");
      return null;
    }
    default:
      return null;
  }
}

function EventItem({ event }: { event: RlEvent }) {
  const { t } = useTranslation(["live", "common"]);
  const Icon = eventIcons[event.type] ?? CircleDot;
  const detail = eventDetail(event, t);
  return (
    <div className="animate-slide-down flex items-center gap-2 px-4 py-1.5 text-[11px]">
      <Icon size={11} className={cn("shrink-0", eventColors[event.type] ?? "text-text-tertiary")} />
      <span className="truncate text-text-secondary">
        {t(eventTranslationKeys[event.type] ?? `live:events.${event.type}`) ?? event.type}
      </span>
      {detail && (
        <span className="truncate font-medium text-text-primary">{detail}</span>
      )}
      <span className="ml-auto shrink-0 font-mono text-[10px] text-text-muted">
        {formatDateTime(event.timestamp * 1000)}
      </span>
    </div>
  );
}
