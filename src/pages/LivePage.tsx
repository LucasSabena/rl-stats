import { useState } from "react";
import { useLiveMatch } from "@/hooks/useLiveMatch";
import { LiveDashboard } from "@/components/live/LiveDashboard";
import { PageContainer } from "@/components/layout/PageContainer";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { Button } from "@/components/ui/Button";
import { ShareModal } from "@/components/share/ShareModal";
import { useSettings } from "@/hooks/useSettings";
import { useLiveStore } from "@/stores/liveStore";
import { useTranslation } from "react-i18next";
import { Share2 } from "lucide-react";
import { finishedMatchCard, shareIdentity } from "@/lib/share/build";

export function LivePage() {
  useLiveMatch();
  const { t, i18n } = useTranslation(["live", "common", "share", "history"]);

  const [shareOpen, setShareOpen] = useState(false);
  const { data: settings } = useSettings();
  const lastMatchSummary = useLiveStore((s) => s.lastMatchSummary);

  return (
    <PageContainer>
      {lastMatchSummary && (
        <div className="-mt-2 flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            leftIcon={Share2}
            onClick={() => setShareOpen(true)}
          >
            {t("common:buttons.share")}
          </Button>
        </div>
      )}
      <ErrorBoundary>
        <LiveDashboard />
      </ErrorBoundary>

      <ShareModal
        isOpen={shareOpen}
        onClose={() => setShareOpen(false)}
        card={
          shareOpen && lastMatchSummary
            ? finishedMatchCard(
                lastMatchSummary,
                shareIdentity(settings, t("common:self")),
                t,
                i18n.language,
              )
            : null
        }
      />
    </PageContainer>
  );
}
