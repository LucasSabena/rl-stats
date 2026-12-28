import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  deleteEpicTotals,
  deleteSeasonHistory,
  getEpicTotals,
  getHistoryImport,
  getMatchOrigin,
  getSeasonHistories,
  saveEpicReport,
  saveSeasonHistory,
  type HistoryImportStatus,
  type ImportProgress,
} from "@/lib/api";

const IMPORT_KEY = ["history-import"];
const SEASONS_KEY = ["season-histories"];
const EPIC_KEY = ["epic-totals"];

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

/** Totals of the account since it was created. `null` without Epic's report. */
export function useEpicTotals() {
  return useQuery({ queryKey: EPIC_KEY, queryFn: getEpicTotals });
}

export function useSaveEpicReport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: saveEpicReport,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: EPIC_KEY }),
  });
}

export function useDeleteEpicTotals() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deleteEpicTotals,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: EPIC_KEY }),
  });
}
