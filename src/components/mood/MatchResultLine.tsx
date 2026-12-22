import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { PendingMood } from "@/stores/moodInboxStore";

const TONE = {
  win: "text-accent-success",
  loss: "text-accent-danger",
  draw: "text-text-secondary",
};

/** "Ganaste 3-2": which match the question is about. */
export function MatchResultLine({ match, className }: { match: PendingMood; className?: string }) {
  const { t } = useTranslation("mood");
  const { result, scoreFor, scoreAgainst } = match;
  const score = scoreFor !== null && scoreAgainst !== null ? `${scoreFor}-${scoreAgainst}` : "";
  return (
    <p className={cn("text-sm text-text-secondary", className)}>
      {result ? (
        <span className={cn("font-medium", TONE[result])}>
          {t(`result.${result}`, { score }).trim()}
        </span>
      ) : (
        t("result.unknown")
      )}
    </p>
  );
}
