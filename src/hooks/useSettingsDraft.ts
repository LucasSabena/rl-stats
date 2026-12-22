import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import i18n from "@/i18n";
import { refreshSettingsQueries, useSettings } from "@/hooks/useSettings";
import { invalidKeys, type SettingKey } from "@/lib/settingsSchema";
import { saveSettingsDraft } from "@/lib/settingsSave";
import type { AppSettings } from "@/lib/types";
import { useSettingsDraftStore } from "@/stores/settingsDraftStore";
import { useUIStore } from "@/stores/uiStore";

/** Saved settings with the pending edits on top, and what to do with them. */
export function useSettingsDraft() {
  const query = useSettings();
  const queryClient = useQueryClient();
  const draft = useSettingsDraftStore((state) => state.draft);
  const isSaving = useSettingsDraftStore((state) => state.isSaving);
  const saved = query.data;

  const values = useMemo(
    () => (saved ? ({ ...saved, ...draft } as AppSettings) : undefined),
    [saved, draft],
  );
  const invalid = useMemo(() => invalidKeys(draft), [draft]);

  const change = useCallback(
    (patch: Partial<AppSettings>) => {
      if (saved) useSettingsDraftStore.getState().change(patch, saved);
    },
    [saved],
  );

  /** Resolves to whether the edits are now saved. */
  const save = useCallback(async (): Promise<boolean> => {
    const store = useSettingsDraftStore.getState();
    const pending = store.draft;
    if (!saved || store.isSaving) return false;
    if (Object.keys(pending).length === 0) return true;
    if (invalidKeys(pending).length > 0) return false;

    const { addToast } = useUIStore.getState();
    store.setSaving(true);
    try {
      const warnings = await saveSettingsDraft(saved, pending);
      // Into the cache first: the page must not flash the old values between
      // dropping the draft and the refetch coming back.
      queryClient.setQueryData<AppSettings>(["settings"], (current) => ({
        ...(current ?? saved),
        ...pending,
      }));
      useSettingsDraftStore.getState().settle(pending);
      refreshSettingsQueries(queryClient);
      addToast({ type: "success", title: i18n.t("settings:form.save.saved") });
      for (const warning of warnings) {
        addToast({
          type: "warning",
          title: i18n.t(`settings:form.save.warnings.${warning}.title`),
          message: i18n.t(`settings:form.save.warnings.${warning}.message`),
          duration: 9000,
        });
      }
      return true;
    } catch (error) {
      addToast({
        type: "error",
        title: i18n.t("settings:form.save.error"),
        message: error instanceof Error ? error.message : String(error),
      });
      return false;
    } finally {
      useSettingsDraftStore.getState().setSaving(false);
    }
  }, [saved, queryClient]);

  return {
    saved,
    values,
    changed: Object.keys(draft) as SettingKey[],
    invalid,
    isSaving,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
    change,
    save,
    discard: useSettingsDraftStore.getState().discard,
  };
}
