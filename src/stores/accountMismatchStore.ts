import { create } from "zustand";

export interface MismatchInfo {
  /** Where the account was seen: open in Steam, or playing a match. */
  source: "steam" | "match";
  detectedPrimaryId: string;
  detectedPlayerName: string;
  currentProfileId: string;
  currentProfileName: string;
  /** Another profile this account seems to belong to. */
  matchedProfileId: string | null;
  matchedProfileName: string | null;
  /** The account is that profile's, not just one with the same name. */
  matchedProfileIsExactPrimaryId: boolean;
}

interface AccountMismatchState {
  mismatch: MismatchInfo | null;
  /** Accounts already answered for: not asked again until the app restarts. */
  answered: string[];
  setMismatch: (info: MismatchInfo) => void;
  dismiss: () => void;
}

const keyOf = (info: MismatchInfo) => `${info.currentProfileId}:${info.detectedPrimaryId}`;

export const useAccountMismatchStore = create<AccountMismatchState>((set) => ({
  mismatch: null,
  answered: [],
  setMismatch: (info) =>
    set((state) => (state.answered.includes(keyOf(info)) ? state : { mismatch: info })),
  dismiss: () =>
    set((state) =>
      state.mismatch
        ? { mismatch: null, answered: [...state.answered, keyOf(state.mismatch)] }
        : state,
    ),
}));
