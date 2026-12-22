import { create } from "zustand";
import type { Update } from "@tauri-apps/plugin-updater";
import { checkForUpdate, restartApp } from "@/lib/api";

export type UpdatePhase =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "installing"
  | "error";

/** Causes worth telling apart: each one has something different to do. */
export type UpdateErrorKind = "network" | "unavailable" | "signature" | "unknown";

interface UpdateState {
  phase: UpdatePhase;
  version: string | null;
  notes: string;
  /** 0-100, or null while the size of the download is unknown. */
  progress: number | null;
  error: { kind: UpdateErrorKind; detail: string } | null;
  checkedAt: number | null;
  /** The notice was put off; the header button stays. */
  dismissed: boolean;

  /** `silent` leaves no trace when it fails: used by the periodic check. */
  check: (options?: { silent?: boolean }) => Promise<void>;
  install: () => Promise<void>;
  cancel: () => void;
  dismiss: () => void;
  reopen: () => void;
}

// The plugin's handle is a live resource, not data: it stays out of the store.
let pending: Update | null = null;
let cancelled = false;

export function classifyUpdateError(detail: string): UpdateErrorKind {
  const text = detail.toLowerCase();
  if (text.includes("signature")) return "signature";
  if (text.includes("404") || text.includes("not found") || text.includes("valid release json")) {
    return "unavailable";
  }
  if (/connect|network|fetch|dns|timed? ?out|sending request/.test(text)) return "network";
  return "unknown";
}

const detailOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const useUpdateStore = create<UpdateState>()((set, get) => ({
  phase: "idle",
  version: null,
  notes: "",
  progress: null,
  error: null,
  checkedAt: null,
  dismissed: false,

  check: async ({ silent = false } = {}) => {
    const { phase: before } = get();
    if (before === "checking" || before === "downloading" || before === "installing") return;
    // A silent check must not make a visible notice blink.
    if (!silent) set({ phase: "checking", error: null });
    try {
      const update = await checkForUpdate();
      if (!update) {
        pending = null;
        set({ phase: "upToDate", version: null, notes: "", error: null, checkedAt: Date.now() });
        return;
      }
      const isNew = update.version !== get().version;
      pending = update;
      set({
        phase: "available",
        version: update.version,
        notes: update.body ?? "",
        error: null,
        checkedAt: Date.now(),
        dismissed: isNew ? false : get().dismissed,
      });
    } catch (error) {
      if (silent) return;
      const detail = detailOf(error);
      set({ phase: "error", error: { kind: classifyUpdateError(detail), detail } });
    }
  },

  install: async () => {
    const { phase } = get();
    if (phase === "downloading" || phase === "installing") return;
    if (!pending) await get().check();
    const update = pending;
    if (!update) return;

    cancelled = false;
    set({ phase: "downloading", progress: null, error: null, dismissed: false });
    try {
      let total = 0;
      let received = 0;
      await update.download((event) => {
        if (event.event === "Started") total = event.data.contentLength ?? 0;
        if (event.event === "Progress" && total > 0) {
          received += event.data.chunkLength;
          set({ progress: Math.min(100, Math.round((received / total) * 100)) });
        }
      });
      if (cancelled) return;
      set({ phase: "installing", progress: 100 });
      await update.install();
      await restartApp();
    } catch (error) {
      if (cancelled) return;
      const detail = detailOf(error);
      set({ phase: "error", error: { kind: classifyUpdateError(detail), detail } });
    }
  },

  cancel: () => {
    if (get().phase !== "downloading") return;
    cancelled = true;
    // Closing the handle aborts the download, so the next try needs a new one.
    void pending?.close().catch(() => undefined);
    pending = null;
    set({ phase: "available", progress: null });
  },

  dismiss: () => set({ dismissed: true }),
  reopen: () => set({ dismissed: false }),
}));
