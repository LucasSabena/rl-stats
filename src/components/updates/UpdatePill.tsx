import { useTranslation } from "react-i18next";
import { ArrowDownToLine } from "lucide-react";
import { useUpdateStore } from "@/stores/updateStore";

/** Stays in the header after the notice is put off, until it is installed. */
export function UpdatePill() {
  const { t } = useTranslation("common");
  const { phase, version, progress, dismissed, reopen } = useUpdateStore();
  if (!version || (phase === "available" && !dismissed)) return null;

  return (
    <button
      type="button"
      onClick={reopen}
      className="flex h-8 items-center gap-1.5 rounded-md bg-accent-primary px-2.5 text-[13px] font-semibold text-accent-primary-fg transition-colors hover:bg-accent-primary-hover"
    >
      <ArrowDownToLine size={15} aria-hidden="true" />
      {phase === "downloading" && progress !== null
        ? `${progress}%`
        : t("update.pill", { version })}
    </button>
  );
}
