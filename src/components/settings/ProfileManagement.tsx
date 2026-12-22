import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { useActiveProfile, useProfiles, useProfileMutations } from "@/hooks/useProfiles";
import { getProfileComparison, restartApp } from "@/lib/api";
import { formatDateTime } from "@/lib/utils";
import { Crown, Plus } from "lucide-react";
import { SettingsGroup } from "./form";
import {
  CreateProfileModal,
  DeleteProfileModal,
  SwitchProfileModal,
  RenameProfileModal,
} from "@/components/settings/ProfileModals";

export function ProfileManagement() {
  const { t } = useTranslation(["profiles", "common"]);
  const profilesQuery = useProfiles();
  const activeProfileQuery = useActiveProfile();
  const {
    createProfile: createProfileMutation,
    switchProfile: switchProfileMutation,
    deleteProfile: deleteProfileMutation,
    renameProfile: renameProfileMutation,
  } = useProfileMutations();

  const profiles = profilesQuery.data ?? [];
  const activeProfile = activeProfileQuery.data ?? null;
  const isLoading =
    profilesQuery.isLoading ||
    activeProfileQuery.isLoading ||
    createProfileMutation.isPending ||
    switchProfileMutation.isPending ||
    deleteProfileMutation.isPending ||
    renameProfileMutation.isPending;

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [isSwitchOpen, setIsSwitchOpen] = useState(false);
  const [isRenameOpen, setIsRenameOpen] = useState(false);
  const [pendingProfileId, setPendingProfileId] = useState<string | null>(null);
  const [pendingProfileName, setPendingProfileName] = useState<string>("");
  const [renameCurrentName, setRenameCurrentName] = useState<string>("");
  const [createError, setCreateError] = useState("");
  const [renameError, setRenameError] = useState("");

  const openDelete = (id: string, name: string) => {
    setPendingProfileId(id);
    setPendingProfileName(name);
    setIsDeleteOpen(true);
  };

  const openSwitch = (id: string, name: string) => {
    setPendingProfileId(id);
    setPendingProfileName(name);
    setIsSwitchOpen(true);
  };

  const openRename = (id: string, name: string) => {
    setPendingProfileId(id);
    setRenameCurrentName(name);
    setRenameError("");
    setIsRenameOpen(true);
  };

  const handleCreateConfirm = async (name: string, playerName: string) => {
    const trimmed = name.trim();
    const trimmedPlayerName = playerName.trim();
    if (!trimmed) return;
    if (profiles.some((p) => p.name.toLowerCase() === trimmed.toLowerCase())) {
      setCreateError(t("profiles:errors.duplicateName"));
      return;
    }
    setCreateError("");
    try {
      const created = await createProfileMutation.mutateAsync({
        name: trimmed,
        playerName: trimmedPlayerName,
      });
      await switchProfileMutation.mutateAsync(created.id);
      setIsCreateOpen(false);
      await restartApp();
    } catch {
      // The modal stays open so the error is visible
    }
  };

  const handleSwitchConfirm = async () => {
    if (!pendingProfileId) return;
    await switchProfileMutation.mutateAsync(pendingProfileId);
    setIsSwitchOpen(false);
    await restartApp();
  };

  const handleDeleteConfirm = async () => {
    if (!pendingProfileId) return;
    if (profiles.length <= 1) {
      setIsDeleteOpen(false);
      return;
    }
    if (activeProfile?.id === pendingProfileId) {
      setIsDeleteOpen(false);
      return;
    }
    await deleteProfileMutation.mutateAsync(pendingProfileId);
    setIsDeleteOpen(false);
  };

  const handleRenameConfirm = async (newName: string) => {
    if (!pendingProfileId) return;
    const trimmed = newName.trim();
    if (!trimmed) {
      setRenameError(t("profiles:errors.emptyName"));
      return;
    }
    if (trimmed === renameCurrentName) {
      setIsRenameOpen(false);
      return;
    }
    if (profiles.some((p) => p.name.toLowerCase() === trimmed.toLowerCase())) {
      setRenameError(t("profiles:errors.duplicateName"));
      return;
    }
    setRenameError("");
    await renameProfileMutation.mutateAsync({ id: pendingProfileId, newName: trimmed });
    setIsRenameOpen(false);
  };

  return (
    <div className="space-y-7">
      <SettingsGroup
        title={t("profiles:title")}
        description={t("profiles:description")}
        aside={
          <Button variant="secondary" leftIcon={Plus} onClick={() => setIsCreateOpen(true)} disabled={isLoading}>
            {t("profiles:buttons.create")}
          </Button>
        }
      >
        <div data-setting="profiles" className="divide-y divide-border-subtle">
          {profiles.length === 0 && !isLoading && (
            <p className="px-4 py-3.5 text-[13px] text-text-muted">{t("profiles:noProfiles")}</p>
          )}
          {profiles.map((profile) => {
            const isActive = activeProfile?.id === profile.id;
            return (
              <div key={profile.id} className="flex items-center justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-text-primary">{profile.name}</p>
                  {isActive && (
                    <p className="text-[13px] text-accent-success">{t("profiles:activeLabel")}</p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {!isActive && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => openSwitch(profile.id, profile.name)}
                      disabled={isLoading}
                    >
                      {t("profiles:buttons.activate")}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => openRename(profile.id, profile.name)}
                    disabled={isLoading}
                  >
                    {t("profiles:buttons.rename")}
                  </Button>
                  {!isActive && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => openDelete(profile.id, profile.name)}
                      disabled={profiles.length <= 1 || isLoading}
                      className="hover:text-accent-danger"
                    >
                      {t("profiles:buttons.delete")}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </SettingsGroup>

      {profiles.length > 1 && <ProfileComparison />}

      <CreateProfileModal
        isOpen={isCreateOpen}
        onClose={() => {
          setIsCreateOpen(false);
          setCreateError("");
        }}
        onConfirm={handleCreateConfirm}
        isLoading={isLoading}
        error={createError}
      />
      <DeleteProfileModal
        isOpen={isDeleteOpen}
        onClose={() => setIsDeleteOpen(false)}
        onConfirm={handleDeleteConfirm}
        profileName={pendingProfileName}
        isLoading={isLoading}
      />
      <SwitchProfileModal
        isOpen={isSwitchOpen}
        onClose={() => setIsSwitchOpen(false)}
        onConfirm={handleSwitchConfirm}
        profileName={pendingProfileName}
        isLoading={isLoading}
      />
      <RenameProfileModal
        isOpen={isRenameOpen}
        onClose={() => {
          setIsRenameOpen(false);
          setRenameError("");
        }}
        onConfirm={handleRenameConfirm}
        currentName={renameCurrentName}
        isLoading={isLoading}
        error={renameError}
      />
    </div>
  );
}

/** Side-by-side stats for all profiles ("my accounts"). */
function ProfileComparison() {
  const { t } = useTranslation(["profiles", "common"]);
  const { data, isLoading } = useQuery({
    queryKey: ["profileComparison"],
    queryFn: getProfileComparison,
    staleTime: 60_000,
  });

  const rows = data ?? [];
  if (isLoading && rows.length === 0) return null;

  const formatRate = (rate: number | null) =>
    rate == null ? "—" : `${Math.round(rate * 100)}%`;

  return (
    <SettingsGroup
      title={t("profiles:comparison.title")}
      description={t("profiles:comparison.description")}
    >
      <div className="overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead>
            <tr className="border-b border-border-subtle text-text-muted">
              <th scope="col" className="px-4 py-2 font-medium">
                {t("profiles:comparison.profile")}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t("profiles:comparison.matches")}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t("profiles:comparison.winRate")}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t("profiles:comparison.training")}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t("profiles:comparison.lastMatch")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle/60">
            {rows.map((row) => (
              <tr key={row.id} className="text-text-secondary">
                <td className="px-4 py-2">
                  <span className="flex items-center gap-1.5">
                    {row.isActive && (
                      <Crown size={12} className="text-accent-primary" aria-hidden="true" />
                    )}
                    <span className="font-medium text-text-primary">{row.name}</span>
                    {row.playerName && (
                      <span className="truncate text-text-tertiary">· {row.playerName}</span>
                    )}
                  </span>
                </td>
                <td className="px-4 py-2 text-right font-mono">{row.matches}</td>
                <td className="px-4 py-2 text-right font-mono">
                  {formatRate(row.winRate)}
                </td>
                <td className="px-4 py-2 text-right font-mono">{row.trainingSessions}</td>
                <td className="px-4 py-2 text-right">
                  {row.lastMatchAt
                    ? formatDateTime(Date.parse(row.lastMatchAt))
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SettingsGroup>
  );
}
