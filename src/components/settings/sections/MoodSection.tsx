import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { useSettingsDraft } from "@/hooks/useSettingsDraft";
import { previewPrompt } from "@/lib/api";
import { useMoodInboxStore } from "@/stores/moodInboxStore";
import { useUIStore } from "@/stores/uiStore";
import { NumberSetting, SettingRow, SettingsGroup, ToggleSetting } from "../form";

export function MoodSection() {
  const { t } = useTranslation("settings");
  const { values } = useSettingsDraft();
  const addToast = useUIStore((state) => state.addToast);
  const previewInApp = useMoodInboxStore((state) => state.preview);

  const enabled = values?.moodPromptEnabled ?? true;
  const overGame = enabled && (values?.promptInGame ?? true);

  const tryIt = async () => {
    if (!overGame) {
      previewInApp();
      return;
    }
    try {
      await previewPrompt();
    } catch (error) {
      addToast({ type: "error", title: t("form.mood.tryFailed"), message: String(error) });
    }
  };

  return (
    <div className="space-y-7">
      <SettingsGroup title={t("form.groups.mood.title")} description={t("form.groups.mood.hint")}>
        <ToggleSetting name="moodPromptEnabled" />
        <ToggleSetting name="promptInGame" disabled={!enabled} />
        <ToggleSetting name="promptFocusEnabled" disabled={!overGame} />
        <NumberSetting name="promptTimeoutSecs" unit={t("form.units.seconds")} />
        <ToggleSetting name="promptOnlyWhenGameRunning" disabled={!overGame} />
        <SettingRow name="tryPrompt">
          <Button variant="secondary" onClick={() => void tryIt()} disabled={!enabled}>
            {t("form.mood.try")}
          </Button>
        </SettingRow>
      </SettingsGroup>
    </div>
  );
}
