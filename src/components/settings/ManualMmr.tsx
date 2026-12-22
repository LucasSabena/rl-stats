import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getLocalMmr, setLocalMmr } from "@/lib/api";
import { useSettings } from "@/hooks/useSettings";
import { useUIStore } from "@/stores/uiStore";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { cn } from "@/lib/utils";
import { fieldClass, SettingRow } from "./form";

const PLAYLISTS = [
  "duel",
  "doubles",
  "standard",
  "hoops",
  "rumble",
  "dropshot",
  "snowday",
  "quads",
] as const;

export function ManualMmr() {
  const { t, i18n } = useTranslation(["settings", "common"]);
  const { data: settings } = useSettings();
  const addToast = useUIStore((state) => state.addToast);
  const queryClient = useQueryClient();
  const [playlist, setPlaylist] = useState<string>("standard");
  const [mmr, setMmr] = useState<string>("");

  const hasProfile = Boolean(settings?.localPrimaryId);

  const { data: entries } = useQuery({
    queryKey: ["local-mmr-entries"],
    queryFn: getLocalMmr,
    enabled: hasProfile,
  });
  const current = entries?.[playlist];

  const mutation = useMutation({
    mutationFn: () => setLocalMmr(playlist, Number(mmr)),
    onSuccess: () => {
      addToast({
        type: "success",
        title: t("settings:manualMmr.saved"),
        message: t("settings:manualMmr.savedMessage", {
          playlist: t(`settings:playlistNames.${playlist}`),
          mmr,
        }),
      });
      setMmr("");
      void queryClient.invalidateQueries({ queryKey: ["local-mmr-entries"] });
    },
    onError: (err: Error) =>
      addToast({
        type: "error",
        title: t("settings:manualMmr.error"),
        message: err.message || t("settings:manualMmr.errorMessage"),
      }),
  });

  const mmrNum = Number(mmr);
  const valid = mmr.trim() !== "" && Number.isInteger(mmrNum) && mmrNum >= 0 && mmrNum <= 3000;

  if (!hasProfile) {
    return <SettingRow name="manualMmr" hint={t("settings:manualMmr.noProfile")} />;
  }

  return (
    <SettingRow
      name="manualMmr"
      hint={
        current
          ? [
              `${t("settings:manualMmr.current")} ${current.mmr}`,
              current.estimated
                ? t("settings:manualMmr.estimated", { count: current.matchesSinceRefresh })
                : t("settings:manualMmr.trusted"),
              current.updatedAt && new Date(current.updatedAt).toLocaleDateString(i18n.language),
            ]
              .filter(Boolean)
              .join(" · ")
          : t("settings:manualMmr.noEntry")
      }
    >
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) mutation.mutate();
        }}
      >
        <Select
          className="w-44"
          value={playlist}
          onChange={setPlaylist}
          aria-label={t("settings:manualMmr.playlist")}
          options={PLAYLISTS.map((key) => ({
            value: key,
            label: t(`settings:playlistNames.${key}`),
          }))}
        />
        <input
          type="number"
          min={0}
          max={3000}
          value={mmr}
          onChange={(event) => setMmr(event.target.value)}
          placeholder={current ? String(current.mmr) : "1363"}
          aria-label={t("settings:manualMmr.mmr")}
          className={cn(fieldClass, "w-24 text-right tabular-nums")}
        />
        <Button type="submit" variant="secondary" disabled={!valid} isLoading={mutation.isPending}>
          {t("settings:manualMmr.save")}
        </Button>
      </form>
    </SettingRow>
  );
}
