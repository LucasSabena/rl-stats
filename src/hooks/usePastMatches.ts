import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  deleteSeasonHistory,
  getHistoryImport,
  getMatchOrigin,
  getSeasonHistories,
  saveSeasonHistory,
  type HistoryImportStatus,
  type ImportProgress,
} from "@/lib/api";

const IMPORT_KEY = ["history-import"];
const SEASONS_KEY = ["season-histories"];

/** What was imported so far, and the import that is running, live. */
export function useHistoryImport() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: IMPORT_KEY,
    queryFn: getHistoryImport,
    refetchOnMount: "always",
  });

  useEffect(() => {
    const listener = listen<ImportProgress>("history-import-progress", ({ payload }) => {
      queryClient.setQueryData<HistoryImportStatus>(IMPORT_KEY, (status) =>
        status ? { ...status, progress: payload } : status,
      );
      // Old matches change nearly every screen.
      if (!payload.running) void queryClient.invalidateQueries();
    });
    return () => void listener.then((unlisten) => unlisten(), () => {});
  }, [queryClient]);

  return query;
}

/** Where a match came from. `null` when the app recorded it. */
export function useMatchOrigin(matchId: number) {
  return useQuery({
    queryKey: ["match-detail", matchId, "origin"],
    queryFn: () => getMatchOrigin(matchId),
  });
}

export function useSeasonHistories() {
  return useQuery({ queryKey: SEASONS_KEY, queryFn: getSeasonHistories });
}

export function useSaveSeasonHistory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: saveSeasonHistory,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SEASONS_KEY }),
  });
}

export function useDeleteSeasonHistory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deleteSeasonHistory,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SEASONS_KEY }),
  });
}
