import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getVersion } from "@tauri-apps/api/app";
import { Button } from "@/components/ui/Button";
import { ReleaseNotes } from "@/components/updates/ReleaseNotes";
import { useUpdateStore } from "@/stores/updateStore";
import { SettingRow, SettingsGroup } from "./form";

export function UpdateSettings() {
  const { t, i18n } = useTranslation(["settings", "common"]);
  const { phase, version, notes, progress, error, checkedAt, check, install, cancel } =
    useUpdateStore();
  const [installed, setInstalled] = useState("");

  useEffect(() => {
    void getVersion()
      .then(setInstalled)
      .catch(() => undefined);
  }, []);

  const hasUpdate = version !== null && phase !== "upToDate";
  const status =
    phase === "downloading"
      ? progress === null
        ? t("common:update.downloading")
        : t("common:update.downloadingProgress", { progress })
      : phase === "installing"
        ? t("common:update.installing")
        : phase === "error" && error
          ? t(`common:update.errors.${error.kind}`)
          : hasUpdate
            ? t("settings:form.updates.available", { version })
            : phase === "upToDate" && checkedAt
              ? t("settings:form.updates.upToDate", {
                  time: new Date(checkedAt).toLocaleTimeString(i18n.language, {
                    hour: "2-digit",
                    minute: "2-digit",
                  }),
                })
              : t("settings:form.updates.hint");

  return (
    <SettingsGroup title={t("settings:form.groups.updates.title")}>
      <SettingRow
        name="updates"
        label={
          installed
            ? t("settings:form.updates.installed", { version: installed })
            : t("settings:form.updates.app")
        }
        hint={status}
      >
        {phase === "downloading" ? (
          <Button variant="secondary" onClick={cancel}>
            {t("common:buttons.cancel")}
          </Button>
        ) : hasUpdate ? (
          <Button onClick={() => void install()} isLoading={phase === "installing"}>
            {t("common:update.install")}
          </Button>
        ) : (
          <Button variant="secondary" onClick={() => void check()} isLoading={phase === "checking"}>
            {t("settings:form.updates.check")}
          </Button>
        )}
      </SettingRow>
      {hasUpdate && notes && (
        <div className="px-4 py-3.5">
          <ReleaseNotes notes={notes} />
        </div>
      )}
      {phase === "error" && error && (
        <p className="break-words px-4 py-3 font-mono text-xs text-text-muted">{error.detail}</p>
      )}
    </SettingsGroup>
  );
}
