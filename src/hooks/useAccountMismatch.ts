import { useEffect } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useAccountMismatchStore, type MismatchInfo } from "@/stores/accountMismatchStore";
import {
  createProfile,
  detectLocalAccounts,
  findMatchingProfile,
  getActiveProfile,
  getSettings,
  listProfiles,
  restartApp,
  switchProfile,
  updateProfilePlayerIdentity,
} from "@/lib/api";

interface RawMismatchPayload {
  detected_primary_id: string;
  detected_player_name: string;
  current_profile_id: string;
  current_profile_name: string;
  matched_profile_id: string | null;
  matched_profile_name: string | null;
  matched_profile_is_exact_primary_id?: boolean;
  auto_switch_enabled?: boolean;
}

/** Opens another profile. The database is chosen on start, hence the restart. */
export async function openProfile(profileId: string): Promise<void> {
  await switchProfile(profileId);
  await restartApp();
}

/** Gives an account a profile of its own and opens it. */
export async function openNewProfile(primaryId: string, playerName: string): Promise<void> {
  const taken = new Set((await listProfiles()).map((profile) => profile.name.toLowerCase()));
  let name = playerName;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${playerName} ${n}`;
  const profile = await createProfile(name, playerName);
  await updateProfilePlayerIdentity(profile.id, primaryId, playerName);
  await openProfile(profile.id);
}

/**
 * The account open in Steam, when it is not the one of the active profile.
 * Seen before any match, so the profile can be changed in time.
 */
async function findSteamMismatch(): Promise<{ info: MismatchInfo; autoSwitch: boolean } | null> {
  const [settings, activeProfile, accounts] = await Promise.all([
    getSettings(),
    getActiveProfile(),
    detectLocalAccounts(),
  ]);
  if (settings.warnOnProfileMismatch === false) return null;

  const account = accounts.find((candidate) => candidate.active);
  const own = [settings.localPrimaryId, ...(settings.linkedPlayerIds ?? [])];
  if (!account || own.includes(account.primary_id)) return null;
  // Steam says nothing about a profile that plays from Epic, or that does not
  // have an account yet.
  if (!own.some((id) => id?.startsWith("Steam|"))) return null;

  const match = await findMatchingProfile(account.primary_id, account.display_name);
  const other = match && match.id !== activeProfile.id ? match : null;
  return {
    info: {
      source: "steam",
      detectedPrimaryId: account.primary_id,
      detectedPlayerName: account.display_name,
      currentProfileId: activeProfile.id,
      currentProfileName: activeProfile.name,
      matchedProfileId: other?.id ?? null,
      matchedProfileName: other?.name ?? null,
      matchedProfileIsExactPrimaryId: other?.local_primary_id === account.primary_id,
    },
    autoSwitch: settings.autoSwitchProfileOnExactMatch ?? false,
  };
}

async function report(info: MismatchInfo, autoSwitch: boolean) {
  if (autoSwitch && info.matchedProfileId && info.matchedProfileIsExactPrimaryId) {
    try {
      await openProfile(info.matchedProfileId);
      return;
    } catch {
      // Could not change on its own: ask.
    }
  }
  useAccountMismatchStore.getState().setMismatch(info);
}

/** Listens for accounts that are not the active profile's. */
export function useAccountMismatch() {
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    let disposed = false;

    void listen<RawMismatchPayload>("account-mismatch", ({ payload }) => {
      void report(
        {
          source: "match",
          detectedPrimaryId: payload.detected_primary_id,
          detectedPlayerName: payload.detected_player_name,
          currentProfileId: payload.current_profile_id,
          currentProfileName: payload.current_profile_name,
          matchedProfileId: payload.matched_profile_id ?? null,
          matchedProfileName: payload.matched_profile_name ?? null,
          matchedProfileIsExactPrimaryId: payload.matched_profile_is_exact_primary_id ?? false,
        },
        payload.auto_switch_enabled ?? false,
      );
    }).then((stop) => {
      // The component can unmount before the async listen() resolves.
      if (disposed) stop();
      else unlisten = stop;
    });

    findSteamMismatch()
      .then((found) => {
        if (found && !disposed) void report(found.info, found.autoSwitch);
      })
      // Steam may not be installed or Tauri may still be starting: the account
      // is checked again in every match.
      .catch(() => undefined);

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
