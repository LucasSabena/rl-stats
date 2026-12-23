import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Clapperboard } from "lucide-react";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Skeleton } from "@/components/ui/Skeleton";
import { useMatchTrack } from "@/hooks/useMatchTrack";
import { hasOtherPitch } from "@/lib/pitch";
import type { MatchDetail } from "@/lib/types";
import { FieldMap } from "../FieldMap";
import { PositionHeatMap, TouchHeatMap } from "./HeatMap";
import { buildLightTrack } from "./lightTrack";
import { MatchReplay } from "./MatchReplay";

type Tab = "replay" | "heat" | "touches";

interface FieldSectionProps {
  match: MatchDetail;
  localPlayerId?: string;
}

/** Everything that happened on the pitch, with as much detail as there is. */
export const FieldSection = memo(function FieldSection({
  match,
  localPlayerId,
}: FieldSectionProps) {
  const { t } = useTranslation("matchDetail");
  const { data: recorded, isLoading } = useMatchTrack(match.id);
  const [picked, setPicked] = useState<Tab | null>(null);

  const light = useMemo(
    () => (recorded || isLoading ? null : buildLightTrack(match)),
    [match, recorded, isLoading],
  );
  const track = recorded ?? light;
  const hasTouches = match.players.some((player) => player.hits?.length);

  if (hasOtherPitch(match.arena)) return null;
  if (isLoading) return <Skeleton className="h-96 w-full rounded-lg" />;
  if (!track && !hasTouches) return null;

  const tabs: Tab[] = [];
  if (track) tabs.push("replay");
  tabs.push("heat");
  if (hasTouches) tabs.push("touches");
  const tab = picked && tabs.includes(picked) ? picked : tabs[0];

  return (
    <section className="overflow-hidden rounded-lg border border-border-subtle bg-bg-surface">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border-subtle px-4 py-2.5">
        <h3 className="micro-label">{t("field.title")}</h3>
        <SegmentedControl
          size="sm"
          aria-label={t("field.title")}
          value={tab}
          onChange={setPicked}
          options={tabs.map((value) => ({
            value,
            label: t(value === "replay" && !recorded ? "field.tabs.light" : `field.tabs.${value}`),
          }))}
        />
      </header>
      <div className="p-4">
        {tab === "replay" && track && (
          // A replay that arrives while looking starts over with the cars.
          <MatchReplay
            key={recorded ? "recorded" : "light"}
            track={track}
            goals={match.goals}
            localId={localPlayerId}
          />
        )}
        {tab === "heat" &&
          (recorded ? (
            <PositionHeatMap track={recorded} localId={localPlayerId} />
          ) : (
            <TouchHeatMap players={match.players} localId={localPlayerId} />
          ))}
        {tab === "touches" && (
          <FieldMap players={match.players} goals={match.goals} localPlayerId={localPlayerId} />
        )}
      </div>
      {!recorded && (
        <p className="flex items-center gap-2 border-t border-border-subtle px-4 py-2.5 text-[11px] text-text-tertiary">
          <Clapperboard size={14} className="shrink-0" aria-hidden="true" />
          {t("field.saveReplay")}
        </p>
      )}
    </section>
  );
});
