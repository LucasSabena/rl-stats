import { useEffect } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useQueryClient } from "@tanstack/react-query";
import i18n from "@/i18n";
import { pushNotification } from "@/stores/notificationStore";
import {
  getConnectionStatus,
  getLiveState,
  mapLiveState,
  type RawLiveMatchState,
} from "@/lib/api";
import { useLiveStore } from "@/stores/liveStore";
import type { SessionSummary, RlEventType } from "@/lib/types";

interface RawSessionSummary {
  match_guid: string;
  duration_seconds: number;
  score_blue: number;
  score_orange: number;
  winner: number | null;
  local_primary_id?: string | null;
  local_team_num?: number | null;
  match_type?: string | null;
  status?: string | null;
  players: {
    id: number;
    primary_id: string;
    name: string;
    team_num: number;
    stats: Record<string, unknown>;
  }[];
}

interface RawLiveEvent {
  id: string;
  type: RlEventType;
  timestamp: number;
  data: Record<string, unknown>;
}

function mapSessionSummary(raw: RawSessionSummary): SessionSummary {
  return {
    ...raw,
    local_primary_id: raw.local_primary_id ?? null,
    local_team_num: raw.local_team_num ?? null,
    status: raw.status ?? null,
  };
}

export type MatchSavedResult = "win" | "loss" | "draw" | "cancelled" | "saved";

/**
 * Outcome shown in the "match saved" toast. Draws and cancelled lobbies have
 * no winner, so treating a null winner as a loss mislabelled them; and when
 * the local player's team is unknown the app cannot claim either result.
 */
export function matchSavedResult(
  summary: Pick<SessionSummary, "winner" | "local_team_num" | "status">,
): MatchSavedResult {
  if (summary.status === "cancelled") return "cancelled";
  if (summary.status === "draw") return "draw";
  if (summary.winner == null) return "cancelled";
  if (summary.local_team_num == null) return "saved";
  return summary.winner === summary.local_team_num ? "win" : "loss";
}

export function useLiveMatch() {
  const queryClient = useQueryClient();
  const setMatch = useLiveStore((state) => state.setMatch);
  const setConnectionStatus = useLiveStore((state) => state.setConnectionStatus);
  const setMatchSummary = useLiveStore((state) => state.setMatchSummary);
  const addEvent = useLiveStore((state) => state.addEvent);
  const reset = useLiveStore((state) => state.reset);
  const setHydrated = useLiveStore((state) => state.setHydrated);

  useEffect(() => {
    let cancelled = false;
    let unlisten: UnlistenFn | null = null;
    let unlisten2: UnlistenFn | null = null;
    let unlisten3: UnlistenFn | null = null;
    let timeoutId: number | null = null;

    async function setup() {
      // Initial load
      try {
        const [match, connection] = await Promise.all([getLiveState(), getConnectionStatus()]);
        if (cancelled) return;
        setConnectionStatus(connection);
        setMatch(match);
        if (!match) {
          reset();
          setConnectionStatus(connection);
        }
      } catch {
        if (!cancelled) {
          reset();
          setConnectionStatus("disconnected");
        }
      } finally {
        if (!cancelled) setHydrated(true);
      }

      // Listen for real-time Tauri events from the Rust backend
      try {
        const un = await listen<RawLiveMatchState>("live-update", (event) => {
          if (cancelled) return;
          const liveState = mapLiveState(event.payload);
          if (liveState) setMatch(liveState);
        });
        if (cancelled) un();
        else unlisten = un;
      } catch {
        // Event listening failed — fall back to polling
      }

      // Listen for match-summary events
      try {
        const un = await listen<RawSessionSummary>("match-summary", (event) => {
          if (cancelled) return;
          const summary = mapSessionSummary(event.payload);
          setMatchSummary(summary);
          void queryClient.invalidateQueries({ queryKey: ["matches"] });
          void queryClient.invalidateQueries({ queryKey: ["analytics"] });
          void queryClient.invalidateQueries({ queryKey: ["sessions"] });
          void queryClient.invalidateQueries({ queryKey: ["rollups"] });
          void queryClient.invalidateQueries({ queryKey: ["insights"] });
          void queryClient.invalidateQueries({ queryKey: ["storageStats"] });

          if (summary.match_type !== "training") {
            const result = matchSavedResult(summary);
            pushNotification({
              type: result === "cancelled" ? "info" : "success",
              title: i18n.t("common:notifications.matchSaved.title", {
                result: i18n.t(`common:notifications.matchSaved.${result}`),
                blue: summary.score_blue,
                orange: summary.score_orange,
              }),
              href: "/history",
            });
          }
        });
        if (cancelled) un();
        else unlisten2 = un;
      } catch {
        // match-summary listening failed — non-critical
      }

      try {
        const un = await listen<RawLiveEvent>("live-event", (event) => {
          if (cancelled) return;
          addEvent(event.payload);
        });
        if (cancelled) un();
        else unlisten3 = un;
      } catch {
        // live-event listening failed — non-critical
      }
    }

    setup();

    // Poll connection status only (match data comes from events).
    // Use chained timeouts so slow responses never overlap.
    const pollConnection = async () => {
      if (cancelled) return;
      try {
        const connection = await getConnectionStatus();
        if (!cancelled) {
          setConnectionStatus(connection);
        }
      } catch {
        if (!cancelled) {
          setConnectionStatus("disconnected");
        }
      } finally {
        if (!cancelled) {
          timeoutId = window.setTimeout(() => {
            void pollConnection();
          }, 2000);
        }
      }
    };

    void pollConnection();

    return () => {
      cancelled = true;
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
      if (unlisten) unlisten();
      if (unlisten2) unlisten2();
      if (unlisten3) unlisten3();
    };
  }, [addEvent, queryClient, reset, setConnectionStatus, setHydrated, setMatch, setMatchSummary]);
}
