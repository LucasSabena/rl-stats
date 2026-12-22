import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderSearch, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { useSettingsDraft } from "@/hooks/useSettingsDraft";
import { configureRlIniAll, detectRlPath, inspectRlPath } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/uiStore";
import {
  Disclosure,
  fieldClass,
  NumberSetting,
  SettingRow,
  SettingsGroup,
  TextSetting,
} from "../form";

const platformOf = (path: string) => (path.toLowerCase().includes("epic") ? "epic" : "steam");
const PLATFORM_NAMES = { steam: "Steam", epic: "Epic Games" } as const;

export function GameSection() {
  const { t } = useTranslation("settings");
  const { values, changed, change } = useSettingsDraft();

  return (
    <div className="space-y-7">
      <SettingsGroup title={t("form.groups.account.title")}>
        <TextSetting name="playerName" placeholder={t("form.playerNamePlaceholder")} />
      </SettingsGroup>

      <SettingsGroup
        title={t("form.groups.installs.title")}
        description={t("form.groups.installs.hint")}
      >
        <InstallList />
        <SettingRow name="platform" changed={changed.includes("platform")}>
          <SegmentedControl
            aria-label={t("form.rows.platform.label")}
            value={values?.platform ?? "auto"}
            onChange={(value) => change({ platform: value === "auto" ? null : value })}
            options={[
              { value: "auto", label: t("form.platformAuto") },
              { value: "steam", label: "Steam" },
              { value: "epic", label: "Epic" },
            ]}
          />
        </SettingRow>
        <Disclosure title={t("form.groups.connection.title")} hint={t("form.groups.connection.hint")}>
          <NumberSetting name="port" />
          <RepairConnection />
        </Disclosure>
      </SettingsGroup>
    </div>
  );
}

function InstallList() {
  const { t } = useTranslation("settings");
  const { values, changed, change } = useSettingsDraft();
  const addToast = useUIStore((state) => state.addToast);
  const [manualPath, setManualPath] = useState("");
  const [busy, setBusy] = useState<"detect" | "add" | null>(null);
  const paths = values?.rlPaths ?? [];

  const addPaths = (found: string[]) => {
    const known = new Set(paths.map((path) => path.toLowerCase()));
    const fresh = found.filter((path) => !known.has(path.toLowerCase()));
    if (fresh.length > 0) change({ rlPaths: [...paths, ...fresh] });
    return fresh.length;
  };

  const detect = async () => {
    setBusy("detect");
    try {
      const found = (await detectRlPath()).filter((install) => install.valid);
      if (found.length === 0) {
        addToast({
          type: "warning",
          title: t("form.installs.notFound"),
          message: t("form.installs.notFoundMessage"),
        });
      } else if (addPaths(found.map((install) => install.path)) === 0) {
        addToast({ type: "info", title: t("form.installs.upToDate") });
      }
    } catch (error) {
      addToast({ type: "error", title: t("form.installs.detectFailed"), message: String(error) });
    } finally {
      setBusy(null);
    }
  };

  const addManual = async () => {
    setBusy("add");
    try {
      const install = await inspectRlPath(manualPath.trim());
      addPaths([install.path]);
      setManualPath("");
    } catch {
      addToast({
        type: "error",
        title: t("form.installs.invalid"),
        message: t("form.installs.invalidMessage"),
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingRow name="rlPaths" changed={changed.includes("rlPaths")} stacked>
      <div className="space-y-2">
        {paths.length === 0 ? (
          <p className="rounded-md border border-dashed border-border-default px-3 py-3 text-[13px] text-text-muted">
            {t("form.installs.empty")}
          </p>
        ) : (
          <ul className="space-y-1.5">
            {paths.map((path) => {
              const platform = platformOf(path);
              const active = values?.activePlatform === platform;
              return (
                <li
                  key={path}
                  className="flex items-center gap-3 rounded-md border border-border-subtle bg-bg-base px-3 py-2"
                >
                  <span className="shrink-0 text-[13px] font-medium text-text-primary">
                    {PLATFORM_NAMES[platform]}
                  </span>
                  <span title={path} className="min-w-0 flex-1 truncate font-mono text-xs text-text-muted">
                    {path}
                  </span>
                  {active && (
                    <span className="shrink-0 text-xs font-medium text-accent-success">
                      {t("form.installs.inUse")}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => change({ rlPaths: paths.filter((entry) => entry !== path) })}
                    aria-label={t("form.installs.remove", { path })}
                    className="-mr-1 shrink-0 rounded p-1 text-text-muted hover:bg-surface-hover hover:text-accent-danger"
                  >
                    <X size={14} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex gap-2">
          <Button
            variant="secondary"
            leftIcon={FolderSearch}
            onClick={() => void detect()}
            isLoading={busy === "detect"}
          >
            {t("form.installs.detect")}
          </Button>
          <form
            className="flex min-w-0 flex-1 gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (manualPath.trim()) void addManual();
            }}
          >
            <input
              value={manualPath}
              onChange={(event) => setManualPath(event.target.value)}
              placeholder={t("form.installs.manualPlaceholder")}
              aria-label={t("form.installs.manualPlaceholder")}
              className={cn(fieldClass, "min-w-0 flex-1")}
            />
            <Button
              type="submit"
              variant="secondary"
              isLoading={busy === "add"}
              disabled={!manualPath.trim()}
            >
              {t("form.installs.add")}
            </Button>
          </form>
        </div>
      </div>
    </SettingRow>
  );
}

/** Rewrites the game's stats file without having to change anything first. */
function RepairConnection() {
  const { t } = useTranslation("settings");
  const { saved } = useSettingsDraft();
  const addToast = useUIStore((state) => state.addToast);
  const [busy, setBusy] = useState(false);
  const paths = saved?.rlPaths ?? [];

  const repair = async () => {
    setBusy(true);
    try {
      await configureRlIniAll(paths, saved?.port);
      addToast({
        type: "success",
        title: t("form.repair.done"),
        message: t("form.repair.doneMessage"),
      });
    } catch (error) {
      addToast({ type: "error", title: t("form.repair.failed"), message: String(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingRow name="repair">
      <Button
        variant="secondary"
        onClick={() => void repair()}
        isLoading={busy}
        disabled={paths.length === 0}
      >
        {t("form.repair.action")}
      </Button>
    </SettingRow>
  );
}
