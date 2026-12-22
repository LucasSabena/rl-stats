import { create } from "zustand";
import type { YearRecap } from "@/lib/api";

interface RecapState {
  playing: YearRecap | null;
  /** Slide it starts from. */
  at: number;
  play: (recap: YearRecap, at?: number) => void;
  close: () => void;
}

/** The recap plays over the whole app, wherever it was started from. */
export const useRecapStore = create<RecapState>((set) => ({
  playing: null,
  at: 0,
  play: (playing, at = 0) => set({ playing, at }),
  close: () => set({ playing: null }),
}));
