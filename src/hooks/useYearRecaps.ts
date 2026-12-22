import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getYearRecaps, markRecapSeen, type YearRecapEntry } from "@/lib/api";

const KEY = ["year-recaps"];

export function useYearRecaps() {
  // The year in progress changes with every match: always worth another look.
  return useQuery({ queryKey: KEY, queryFn: getYearRecaps, refetchOnMount: "always" });
}

export function useMarkRecapSeen() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: markRecapSeen,
    onSuccess: (_, year) => {
      queryClient.setQueryData<YearRecapEntry[]>(KEY, (entries) =>
        entries?.map((entry) => (entry.recap.year === year ? { ...entry, seen: true } : entry)),
      );
    },
  });
}
