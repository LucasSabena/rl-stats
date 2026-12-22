import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { useSettingsStore } from "@/stores/settingsStore";
import { useUIStore } from "@/stores/uiStore";
import { SettingRow, SettingsGroup, ToggleSetting } from "../form";
import { UpdateSettings } from "../UpdateSettings";

const LANGUAGES = [
  { value: "es", label: "Español" },
  { value: "en", label: "English" },
  { value: "pt", label: "Português" },
];

export function AppSection() {
  const { t, i18n } = useTranslation("settings");
  const theme = useUIStore((state) => state.theme);
  const setTheme = useUIStore((state) => state.setTheme);
  const restartOnboarding = useSettingsStore((state) => state.restartOnboarding);

  return (
    <div className="space-y-7">
      <SettingsGroup title={t("form.groups.look.title")} description={t("form.groups.look.hint")}>
        <SettingRow name="language">
          <SegmentedControl
            aria-label={t("form.rows.language.label")}
            value={i18n.language?.split("-")[0] ?? "es"}
            onChange={(language) => void i18n.changeLanguage(language)}
            options={LANGUAGES}
          />
        </SettingRow>
        <SettingRow name="theme">
          <SegmentedControl
            aria-label={t("form.rows.theme.label")}
            value={theme}
            onChange={setTheme}
            options={[
              { value: "dark", label: t("form.theme.dark") },
              { value: "light", label: t("form.theme.light") },
            ]}
          />
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title={t("form.groups.startup.title")}>
        <ToggleSetting name="autoStart" />
      </SettingsGroup>

      <UpdateSettings />

      <SettingsGroup title={t("form.groups.help.title")}>
        <SettingRow name="tour">
          <Button variant="secondary" onClick={restartOnboarding}>
            {t("tour.start")}
          </Button>
        </SettingRow>
      </SettingsGroup>
    </div>
  );
}
