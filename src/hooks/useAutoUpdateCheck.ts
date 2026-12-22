import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { useUpdateStore } from "@/stores/updateStore";

const RECHECK_MS = 6 * 60 * 60 * 1000;

/**
 * Looks for a new version when the app opens and every few hours after that:
 * RL Stats lives in the tray, so "on start" alone can be days apart.
 */
export function useAutoUpdateCheck() {
  useEffect(() => {
    if (!isTauri()) return;
    const check = () => void useUpdateStore.getState().check({ silent: true });
    check();
    const timer = window.setInterval(check, RECHECK_MS);
    return () => window.clearInterval(timer);
  }, []);
}
