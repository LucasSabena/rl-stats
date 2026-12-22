import { useTranslation } from "react-i18next";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { useSettingsDraft } from "@/hooks/useSettingsDraft";
import type { MatchType } from "@/lib/types";
import { NumberSetting, SettingRow, SettingsGroup, ToggleSetting } from "../form";

const MATCH_TYPES = ["ranked", "casual", "tournament", "other"] as const satisfies readonly MatchType[];

export function MatchesSection() {
  const { t } = useTranslation("settings");
  const { values, changed, change } = useSettingsDraft();

  return (
    <div className="space-y-7">
      <SettingsGroup title={t("form.groups.recording.title")}>
        <SettingRow name="defaultMatchType" changed={changed.includes("defaultMatchType")}>
          <SegmentedControl<MatchType>
            aria-label={t("form.rows.defaultMatchType.label")}
            value={values?.defaultMatchType ?? "ranked"}
            onChange={(value) => change({ defaultMatchType: value })}
            options={MATCH_TYPES.map((value) => ({ value, label: t(`matchTypes.${value}`) }))}
          />
        </SettingRow>
        <NumberSetting name="sessionGapMinutes" unit={t("form.units.minutes")} />
        <NumberSetting name="kickoffGoalThresholdSeconds" unit={t("form.units.seconds")} />
        <ToggleSetting name="trainingTrackingEnabled" />
      </SettingsGroup>

      <SettingsGroup title={t("form.groups.goals.title")} description={t("form.groups.goals.hint")}>
        <NumberSetting name="weeklyGoalMatches" />
        <NumberSetting name="weeklyGoalWins" />
      </SettingsGroup>
    </div>
  );
}
