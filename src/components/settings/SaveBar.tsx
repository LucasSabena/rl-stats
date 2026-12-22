import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useSettingsDraft } from "@/hooks/useSettingsDraft";
import type { SettingKey } from "@/lib/settingsSchema";
import { cn } from "@/lib/utils";

/** Always on screen, so there is never a doubt about what is saved. */
export function SaveBar({ onInvalid }: { onInvalid: (key: SettingKey) => void }) {
  const { t } = useTranslation("settings");
  const { changed, invalid, isSaving, save, discard } = useSettingsDraft();
  const dirty = changed.length > 0;

  const submit = () => {
    if (invalid.length > 0) onInvalid(invalid[0]);
    else void save();
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        submit();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <div className="sticky bottom-0 z-20 -mx-6 mt-8 border-t border-border-default bg-bg-elevated px-6 py-3">
      <div className="flex items-center justify-between gap-4">
        <p
          aria-live="polite"
          className={cn(
            "flex items-center gap-2 text-sm",
            invalid.length > 0
              ? "text-accent-danger"
              : dirty
                ? "font-medium text-text-primary"
                : "text-text-muted",
          )}
        >
          {!dirty && <Check size={15} className="text-accent-success" aria-hidden="true" />}
          {invalid.length > 0
            ? t("form.save.invalid", { count: invalid.length })
            : dirty
              ? t("form.save.dirty", { count: changed.length })
              : t("form.save.clean")}
        </p>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="ghost" onClick={discard} disabled={!dirty || isSaving}>
            {t("form.save.discard")}
          </Button>
          <Button onClick={submit} disabled={!dirty} isLoading={isSaving} title="Ctrl+S">
            {t("form.save.save")}
          </Button>
        </div>
      </div>
    </div>
  );
}
