import { create } from "zustand";

export interface PendingMood {
  matchId: number;
  result: "win" | "loss" | "draw" | null;
  scoreFor: number | null;
  scoreAgainst: number | null;
}

/** Id used by the "try it" buttons: shown like a real match, never saved. */
export const PREVIEW_MATCH_ID = 0;

const PREVIEW: PendingMood = {
  matchId: PREVIEW_MATCH_ID,
  result: "win",
  scoreFor: 3,
  scoreAgainst: 2,
};

const MAX_PENDING = 12;

interface MoodInboxState {
  /** Matches still waiting for an answer, newest first. */
  items: PendingMood[];
  add: (item: PendingMood) => void;
  remove: (matchId: number) => void;
  clear: () => void;
  preview: () => void;
}

export const useMoodInboxStore = create<MoodInboxState>()((set) => ({
  items: [],
  add: (item) =>
    set((state) => ({
      items: [item, ...state.items.filter((other) => other.matchId !== item.matchId)].slice(
        0,
        MAX_PENDING,
      ),
    })),
  remove: (matchId) =>
    set((state) => ({ items: state.items.filter((item) => item.matchId !== matchId) })),
  clear: () => set({ items: [] }),
  preview: () =>
    set((state) => ({
      items: [PREVIEW, ...state.items.filter((item) => item.matchId !== PREVIEW_MATCH_ID)],
    })),
}));
