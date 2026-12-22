import { lazy, Suspense, useEffect, useRef } from "react";
import { useMarkRecapSeen, useYearRecaps } from "@/hooks/useYearRecaps";
import { getConnectionStatus } from "@/lib/api";
import { useRecapStore } from "@/stores/recapStore";
import { recapToOpen } from "./story";

const RecapPlayer = lazy(() =>
  import("./RecapPlayer").then((module) => ({ default: module.RecapPlayer })),
);

/**
 * Plays the recap over the app, and opens it by itself the first time there is
 * a finished year to look back on. Never on top of a game that is running.
 */
export function RecapGate({ canOpen }: { canOpen: boolean }) {
  const { playing, at, play, close } = useRecapStore();
  const { data } = useYearRecaps();
  const { mutate: markSeen } = useMarkRecapSeen();
  const offered = useRef(false);

  useEffect(() => {
    if (!canOpen || !data || offered.current) return;
    const recap = recapToOpen(data);
    if (!recap) return;
    // Started with Windows, the app sits in the tray: it waits to be looked at.
    const offer = async () => {
      if (offered.current || !document.hasFocus()) return;
      const status = await getConnectionStatus().catch(() => null);
      if (status === null || status === "connected" || offered.current) return;
      offered.current = true;
      play(recap);
    };
    void offer();
    window.addEventListener("focus", offer);
    return () => window.removeEventListener("focus", offer);
  }, [canOpen, data, play]);

  const year = playing?.year;
  useEffect(() => {
    if (year !== undefined) markSeen(year);
  }, [year, markSeen]);

  if (!playing) return null;
  return (
    <Suspense fallback={null}>
      <RecapPlayer recap={playing} at={at} onClose={close} />
    </Suspense>
  );
}
