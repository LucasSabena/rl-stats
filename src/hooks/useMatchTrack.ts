import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getMatchTrack, getPositionHeat } from "@/lib/api";
import { QUERY_STALE_TIME } from "@/lib/constants";
import { parseTrack } from "@/components/match-detail/field/track";
import i18n from "@/i18n";
import { pushNotification } from "@/stores/notificationStore";

const TRACK_KEY = "match-track";
const HEAT_KEY = "position-heat";

/** Everything that moved in a match. `null` when it has no replay. */
export function useMatchTrack(matchId: number) {
  return useQuery({
    queryKey: [TRACK_KEY, matchId],
    queryFn: async () => parseTrack(await getMatchTrack(matchId)),
    staleTime: Infinity,
    // Half a megabyte each: not worth keeping after leaving the match.
    gcTime: 60_000,
    structuralSharing: false,
  });
}

export function usePositionHeat(
  period: Parameters<typeof getPositionHeat>[0],
  filters: Parameters<typeof getPositionHeat>[1],
) {
  return useQuery({
    queryKey: [HEAT_KEY, period, filters],
    queryFn: () => getPositionHeat(period, filters),
    staleTime: QUERY_STALE_TIME.analytics,
  });
}

/** The game saved a replay and the app completed its match with it. */
export function useReplaysFound() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const listener = listen<number[]>("match-replay-found", ({ payload }) => {
      for (const key of ["match-detail", TRACK_KEY, HEAT_KEY, "custom-breakdown"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      pushNotification({
        type: "success",
        title: i18n.t("common:notifications.replayFound.title", { count: payload.length }),
        message: i18n.t("common:notifications.replayFound.message"),
        href: payload.length === 1 ? `/history/${payload[0]}` : "/history",
      });
    });
    return () => void listener.then((unlisten) => unlisten(), () => {});
  }, [queryClient]);
}
