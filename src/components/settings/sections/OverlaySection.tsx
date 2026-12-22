import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { useSettingsDraft } from "@/hooks/useSettingsDraft";
import { listBroadcastPacks, setOverlayInteractive } from "@/lib/api";
import type { SettingKey } from "@/lib/settingsSchema";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/uiStore";
import { NumberField, SettingRow, SettingsGroup, ToggleSetting } from "../form";
import { OverlayPlacement } from "../OverlayPlacement";

const DRAG_SECONDS = 15;

const ELEMENTS = [
  ["overlayShowScore", "mainScore"],
  ["overlayShowTimer", "gameTimer"],
  ["overlayShowPlayers", "playerList"],
  ["overlayShowNames", "playerNames"],
  ["overlayShowPlayerScore", "playerScore"],
  ["overlayShowStats", "stats"],
  ["overlayShowBoost", "boost"],
  ["overlayShowSpeed", "speed"],
  ["overlayShowMmr", "mmr"],
] as const satisfies readonly (readonly [SettingKey, string])[];

/** These only exist inside the player list. */
const NEEDS_PLAYERS: readonly SettingKey[] = [
  "overlayShowNames",
  "overlayShowPlayerScore",
  "overlayShowStats",
  "overlayShowBoost",
  "overlayShowSpeed",
  "overlayShowMmr",
];

export function OverlaySection() {
  const { t } = useTranslation(["settings", "overlay"]);
  const { saved, values, changed, invalid, change } = useSettingsDraft();
  const packs = useQuery({ queryKey: ["broadcast-packs"], queryFn: listBroadcastPacks });
  const opacity = Math.round((values?.overlayOpacity ?? 0.75) * 100);
  const sizeError = invalid.some((key) => key === "overlayWidth" || key === "overlayHeight");

  return (
    <div className="space-y-7">
      <SettingsGroup description={null}>
        <ToggleSetting name="overlayEnabled" />
      </SettingsGroup>

      <SettingsGroup title={t("settings:form.groups.placement.title")}>
        <SettingRow
          name="overlayPlacement"
          stacked
          changed={changed.includes("overlayPositionX") || changed.includes("overlayPositionY")}
        >
          <OverlayPlacement />
        </SettingRow>
        <SettingRow
          name="overlayWidth"
          changed={changed.includes("overlayWidth") || changed.includes("overlayHeight")}
          error={sizeError ? t("settings:form.sizeRange") : undefined}
        >
          <div className="flex items-center gap-2 text-text-muted">
            <NumberField name="overlayWidth" />
            ×
            <NumberField name="overlayHeight" />
          </div>
        </SettingRow>
        <DragOnScreen available={Boolean(saved?.overlayEnabled)} />
      </SettingsGroup>

      <SettingsGroup title={t("settings:form.groups.overlayLook.title")}>
        <SettingRow name="overlayElements" stacked>
          <div className="grid grid-cols-2 gap-x-6 gap-y-2.5 sm:grid-cols-3">
            {ELEMENTS.map(([key, label]) => {
              const disabled = NEEDS_PLAYERS.includes(key) && !values?.overlayShowPlayers;
              return (
                <label
                  key={key}
                  className={cn(
                    "flex items-center gap-2.5 text-sm text-text-secondary",
                    disabled ? "opacity-45" : "cursor-pointer hover:text-text-primary",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={Boolean(values?.[key])}
                    disabled={disabled}
                    onChange={(event) => change({ [key]: event.target.checked })}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                  {t(`overlay:config.displayElements.${label}`)}
                  {changed.includes(key) && (
                    <span className="h-1.5 w-1.5 rounded-full bg-accent-primary" />
                  )}
                </label>
              );
            })}
          </div>
        </SettingRow>
        <SettingRow name="overlayPlayerScope" changed={changed.includes("overlayPlayerScope")}>
          <SegmentedControl
            aria-label={t("settings:form.rows.overlayPlayerScope.label")}
            value={values?.overlayPlayerScope ?? "all"}
            onChange={(value) => change({ overlayPlayerScope: value })}
            options={[
              { value: "all", label: t("overlay:config.allPlayers") },
              { value: "team", label: t("overlay:config.myTeam") },
            ]}
          />
        </SettingRow>
        <SettingRow name="overlayOpacity" changed={changed.includes("overlayOpacity")}>
          <div className="flex items-center gap-3">
            <input
              type="range"
              min={10}
              max={100}
              step={5}
              value={opacity}
              onChange={(event) => change({ overlayOpacity: Number(event.target.value) / 100 })}
              aria-label={t("settings:form.rows.overlayOpacity.label")}
              className="w-44 accent-[var(--accent)]"
            />
            <span className="w-10 text-right text-sm tabular-nums text-text-secondary">{opacity}%</span>
          </div>
        </SettingRow>
        <SettingRow name="overlayFontScale" changed={changed.includes("overlayFontScale")}>
          <SegmentedControl
            aria-label={t("settings:form.rows.overlayFontScale.label")}
            value={values?.overlayFontScale ?? "medium"}
            onChange={(value) => change({ overlayFontScale: value })}
            options={["small", "medium", "large"].map((value) => ({
              value,
              label: t(`overlay:config.fontSizeOptions.${value}`),
            }))}
          />
        </SettingRow>
        <SettingRow name="overlayPackId" changed={changed.includes("overlayPackId")}>
          <Select
            className="w-56"
            value={values?.overlayPackId ?? ""}
            onChange={(value) => change({ overlayPackId: value })}
            aria-label={t("settings:form.rows.overlayPackId.label")}
            options={[
              { value: "", label: t("overlay:config.packAuto") },
              ...(packs.data?.packs ?? []).map((pack) => ({ value: pack.id, label: pack.name })),
            ]}
          />
        </SettingRow>
        <ToggleSetting name="overlayClickthrough" />
      </SettingsGroup>
    </div>
  );
}

/** Lets the real overlay be dragged over the game for a few seconds. */
function DragOnScreen({ available }: { available: boolean }) {
  const { t } = useTranslation("settings");
  const queryClient = useQueryClient();
  const addToast = useUIStore((state) => state.addToast);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const unlisten = listen("overlay-position-saved", () => {
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
    });
    return () => void unlisten.then((stop) => stop()).catch(() => undefined);
  }, [queryClient]);

  useEffect(() => {
    if (!dragging) return;
    const timer = window.setTimeout(() => setDragging(false), DRAG_SECONDS * 1000);
    return () => window.clearTimeout(timer);
  }, [dragging]);

  const start = async () => {
    try {
      await setOverlayInteractive(DRAG_SECONDS);
      setDragging(true);
    } catch (error) {
      addToast({ type: "error", title: t("form.placement.dragFailed"), message: String(error) });
    }
  };

  return (
    <SettingRow
      name="overlayDrag"
      hint={available ? undefined : t("form.placement.needsOverlay")}
    >
      <Button variant="secondary" onClick={() => void start()} disabled={!available || dragging}>
        {t(dragging ? "form.placement.dragging" : "form.placement.dragStart")}
      </Button>
    </SettingRow>
  );
}
