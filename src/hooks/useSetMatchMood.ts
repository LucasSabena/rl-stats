import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { setMatchMood } from "@/lib/api";

export function invalidateMatchMood(queryClient: QueryClient, matchId: number) {
  void queryClient.invalidateQueries({ queryKey: ["matches"] });
  void queryClient.invalidateQueries({ queryKey: ["match-detail", matchId] });
  void queryClient.invalidateQueries({ queryKey: ["sessionMatches"] });
  void queryClient.invalidateQueries({ queryKey: ["player-analytics-matches"] });
  void queryClient.invalidateQueries({ queryKey: ["session-curve"] });
  void queryClient.invalidateQueries({ queryKey: ["custom-breakdown"] });
}

export function useSetMatchMood() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ matchId, mood }: { matchId: number; mood: string | null }) =>
      setMatchMood(matchId, mood),
    onSuccess: (_, { matchId }) => invalidateMatchMood(queryClient, matchId),
  });
}
