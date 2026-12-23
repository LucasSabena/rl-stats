import { FatiguePanel } from "@/components/analytics/FatiguePanel";
import { ChemistryPanel } from "@/components/analytics/ChemistryPanel";
import { MoodPanel } from "@/components/analytics/MoodPanel";
import { CarsPanel } from "@/components/analytics/CarsPanel";
import { ZonesPanel } from "@/components/analytics/ZonesPanel";
import { CustomBuilderPanel } from "@/components/analytics/CustomBuilderPanel";
import { LazyMount } from "@/components/ui/LazyMount";
import type { AnalyticsPeriod, DateRange, PlaylistFilter, MatchTypeFilter, DataScope } from "@/lib/types";

interface PatternPanelsProps {
  period: AnalyticsPeriod;
  playlist: PlaylistFilter;
  matchType: MatchTypeFilter;
  scope: DataScope;
  playerId: string | null;
  username: string;
  dateLabel: string;
  dateRange?: DateRange;
}

export function PatternPanels(props: PatternPanelsProps) {
  const { period, playlist, matchType, scope, playerId, username, dateLabel, dateRange } = props;
  const shared = { period, playlist, matchType, scope, playerId, username, dateLabel, dateRange };
  return (
    <div className="flex flex-col gap-6">
      {/* Each panel runs its own aggregate query; off-screen ones mount when
          they approach the viewport so the initial load does not fire them
          all at once (visible on small windows/mobile). Panels without data
          render nothing, and `empty:hidden` drops their gap too. */}
      <LazyMount minHeight={320} className="empty:hidden">
        <FatiguePanel {...shared} />
      </LazyMount>
      <div className="grid gap-6 lg:grid-cols-2">
        <LazyMount minHeight={280}>
          <ChemistryPanel {...shared} />
        </LazyMount>
        <LazyMount minHeight={280}>
          <MoodPanel {...shared} />
        </LazyMount>
      </div>
      <LazyMount minHeight={200} className="empty:hidden">
        <CarsPanel {...shared} />
      </LazyMount>
      <LazyMount minHeight={320}>
        <ZonesPanel {...{ period, playlist, matchType, playerId, dateRange }} />
      </LazyMount>
      <LazyMount minHeight={320}>
        <CustomBuilderPanel {...shared} />
      </LazyMount>
    </div>
  );
}
