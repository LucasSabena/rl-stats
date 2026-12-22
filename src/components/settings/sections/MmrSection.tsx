import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { useSettingsDraft } from "@/hooks/useSettingsDraft";
import { useFetchTrackerProfile } from "@/hooks/useTrackerProfile";
import { getMmrProviderHealth, testMmrProvider } from "@/lib/api";
import { parseTrackerUrl, trackerUrl, TRACKER_PLATFORMS } from "@/lib/trackerUrl";
import type { AppSettings } from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  Disclosure,
  fieldClass,
  NumberSetting,
  SettingRow,
  SettingsGroup,
  TextSetting,
  ToggleSetting,
} from "../form";
import { ManualMmr } from "../ManualMmr";

const PRIMARY_PROVIDER = "rlstats-webview";

export function MmrSection() {
  const { t } = useTranslation(["settings", "tracker"]);
  const { saved } = useSettingsDraft();

  const state = (on: unknown) => (
    <span className={cn("text-[13px]", on ? "text-accent-success" : "text-text-muted")}>
      {t(on ? "settings:form.state.on" : "settings:form.state.off")}
    </span>
  );

  return (
    <div className="space-y-7">
      <SettingsGroup title={t("settings:form.groups.mmrAuto.title")}>
        <ToggleSetting name="mmrScraperEnabled" />
        <ProviderStatus />
      </SettingsGroup>

      <SettingsGroup
        title={t("settings:form.groups.mmrManual.title")}
        description={t("settings:form.groups.mmrManual.hint")}
      >
        <ManualMmr />
      </SettingsGroup>

      <SettingsGroup
        title={t("settings:form.groups.mmrOther.title")}
        description={t("settings:form.groups.mmrOther.hint")}
      >
        <Disclosure
          title="Tracker Network"
          hint={t("settings:form.tracker.hint")}
          badge={state(saved?.trackerApiKey)}
        >
          <TrackerFields />
        </Disclosure>
        <Disclosure
          title="RapidAPI"
          hint={t("settings:form.rapidApi.hint")}
          badge={state(saved?.rapidApiEnabled)}
        >
          <ToggleSetting name="rapidApiEnabled" />
          <TextSetting name="rapidApiKey" secret />
        </Disclosure>
        <Disclosure
          title="Parse.bot"
          hint={t("settings:form.parseBot.hint")}
          badge={state(saved?.parsebotEnabled)}
        >
          <ToggleSetting name="parsebotEnabled" />
          <TextSetting name="parsebotApiKey" secret />
          <TextSetting name="parsebotScraperId" />
          <TextSetting name="parsebotEndpoint" />
          <ol className="list-decimal space-y-1 py-3.5 pl-9 pr-4 text-[13px] text-text-muted">
            {(["step1", "step2", "step3", "step4"] as const).map((step) => (
              <li key={step}>{t(`settings:parseBot.howTo.${step}`).replace(/^\d+[.)]\s*/, "")}</li>
            ))}
          </ol>
        </Disclosure>
      </SettingsGroup>
    </div>
  );
}

function ProviderStatus() {
  const { t, i18n } = useTranslation("settings");
  const { saved } = useSettingsDraft();
  const health = useQuery({
    queryKey: ["mmr-provider-health"],
    queryFn: getMmrProviderHealth,
    refetchInterval: 30_000,
    select: (entries) => entries.find((entry) => entry.provider === PRIMARY_PROVIDER),
  });
  const test = useMutation({
    mutationFn: () => testMmrProvider(PRIMARY_PROVIDER),
    onSettled: () => health.refetch(),
  });

  const lastOk = health.data?.lastOkAt ? new Date(health.data.lastOkAt) : null;
  const failing = health.data?.lastStatus === "error";
  const hint = test.data
    ? test.data.message
    : failing
      ? t("form.provider.failing")
      : lastOk
        ? t("form.provider.lastOk", {
            time: lastOk.toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" }),
          })
        : t("form.provider.never");

  return (
    <SettingRow name="mmrProvider" hint={hint}>
      <Button
        variant="secondary"
        onClick={() => test.mutate()}
        isLoading={test.isPending}
        disabled={!saved?.mmrScraperEnabled}
      >
        {t("form.provider.test")}
      </Button>
    </SettingRow>
  );
}

function TrackerFields() {
  const { t } = useTranslation(["settings", "tracker"]);
  const { values, changed, change, save, invalid } = useSettingsDraft();
  const [url, setUrl] = useState("");
  const connect = useFetchTrackerProfile();
  const profile = trackerUrl(values?.trackerPlatform, values?.trackerUsername);

  const applyUrl = (value: string) => {
    setUrl(value);
    const parsed = parseTrackerUrl(value);
    if (parsed) change({ trackerPlatform: parsed.platform, trackerUsername: parsed.username });
  };

  // The lookup runs in Rust with the stored settings, so save them first.
  const saveAndConnect = async () => {
    if (await save()) connect.mutate();
  };

  return (
    <>
      <SettingRow
        name="trackerUrl"
        error={url && !parseTrackerUrl(url) ? t("tracker:setup.parseFail") : undefined}
      >
        <input
          value={url}
          onChange={(event) => applyUrl(event.target.value)}
          placeholder="https://rocketleague.tracker.network/…"
          aria-label={t("settings:form.rows.trackerUrl.label")}
          className={cn(fieldClass, "w-72")}
        />
      </SettingRow>
      <SettingRow name="trackerPlatform" changed={changed.includes("trackerPlatform")}>
        <Select
          className="w-72"
          value={values?.trackerPlatform || "epic"}
          onChange={(value) =>
            change({ trackerPlatform: value as AppSettings["trackerPlatform"] })
          }
          options={TRACKER_PLATFORMS}
          aria-label={t("settings:form.rows.trackerPlatform.label")}
        />
      </SettingRow>
      <TextSetting name="trackerUsername" />
      <TextSetting name="trackerApiKey" secret />
      <ToggleSetting name="trackerAutoRefresh" />
      <NumberSetting name="trackerRefreshIntervalMin" unit={t("settings:form.units.minutes")} />
      <SettingRow
        name="trackerConnect"
        hint={
          connect.isSuccess
            ? t("tracker:setup.successMessage")
            : t("settings:form.rows.trackerConnect.hint")
        }
        error={connect.error?.message}
      >
        <div className="flex gap-2">
          {profile && (
            <Button variant="ghost" rightIcon={ExternalLink} onClick={() => void openUrl(profile)}>
              {t("tracker:setup.openInBrowser")}
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={() => void saveAndConnect()}
            isLoading={connect.isPending}
            disabled={!values?.trackerUsername || invalid.length > 0}
          >
            {t("settings:form.tracker.connect")}
          </Button>
        </div>
      </SettingRow>
    </>
  );
}
