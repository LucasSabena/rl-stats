import { create } from "zustand";
import { sameValue, type SettingKey } from "@/lib/settingsSchema";
import type { AppSettings } from "@/lib/types";

/**
 * Edits made in Settings that are not saved yet.
 *
 * It lives outside the page so that switching section, or leaving Settings to
 * check something, never throws away what was typed. Only keys that differ
 * from the saved value are kept, so `draft` is exactly what will be sent.
 */
interface SettingsDraftState {
  draft: Partial<AppSettings>;
  isSaving: boolean;
  change: (patch: Partial<AppSettings>, saved: AppSettings) => void;
  /** Drops saved keys, keeping anything edited while the save was running. */
  settle: (saved: Partial<AppSettings>) => void;
  discard: () => void;
  setSaving: (isSaving: boolean) => void;
}

export const useSettingsDraftStore = create<SettingsDraftState>()((set) => ({
  draft: {},
  isSaving: false,

  change: (patch, saved) =>
    set((state) => {
      const draft: Record<string, unknown> = { ...state.draft };
      for (const [key, value] of Object.entries(patch)) {
        if (sameValue(value, saved[key as SettingKey])) delete draft[key];
        else draft[key] = value;
      }
      return { draft: draft as Partial<AppSettings> };
    }),

  settle: (saved) =>
    set((state) => ({
      draft: Object.fromEntries(
        Object.entries(state.draft).filter(
          ([key, value]) => !(key in saved) || !sameValue(value, saved[key as SettingKey]),
        ),
      ) as Partial<AppSettings>,
    })),

  discard: () => set({ draft: {} }),
  setSaving: (isSaving) => set({ isSaving }),
}));

export const selectIsDirty = (state: SettingsDraftState) => Object.keys(state.draft).length > 0;
