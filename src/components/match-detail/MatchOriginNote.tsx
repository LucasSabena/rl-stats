import { useTranslation } from "react-i18next";
import { useMatchOrigin } from "@/hooks/usePastMatches";

/** Says where the match came from, when it was not recorded by the app. */
export function MatchOriginNote({ matchId }: { matchId: number }) {
  const { t } = useTranslation("pastMatches");
  const { data: origin } = useMatchOrigin(matchId);
  if (!origin) return null;
  return (
    <p className="mt-2 px-1 text-xs text-text-muted">
      {t(`origin.${origin.source}`)}
      {origin.timeApproximate && <> {t("origin.timeApproximate")}</>}
    </p>
  );
}
