import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { normalizeLang } from "@/i18n";
import { setSettings } from "@/lib/api";
import { useSettings } from "@/hooks/useSettings";

/**
 * Keeps the saved language equal to the one on screen. Rust draws the tray
 * menu and only knows the setting, which starts in Spanish even when the
 * window picked another language from the system.
 */
export function useLanguageSetting() {
  const { i18n } = useTranslation();
  const queryClient = useQueryClient();
  const saved = useSettings().data?.language;
  const shown = normalizeLang(i18n.language);

  useEffect(() => {
    if (!saved || saved === shown) return;
    void setSettings({ language: shown })
      .then(() => queryClient.invalidateQueries({ queryKey: ["settings"] }))
      .catch(() => undefined);
  }, [saved, shown, queryClient]);
}
