import {
  configureRlIniAll,
  createOverlayWindow,
  destroyOverlayWindow,
  getOverlayWindowState,
  notifyOverlaySettingsChanged,
  setOverlayClickthrough,
  setSettings,
  updateOverlayOpacity,
  updateOverlayPosition,
  updateOverlaySize,
} from "@/lib/api";
import type { AppSettings } from "@/lib/types";

/** Things that can fail after the settings themselves were saved. */
export type SaveWarning = "gameFile" | "overlay" | "restartForPort";

const installPaths = (settings: Pick<AppSettings, "rlPaths" | "rlPath">) =>
  settings.rlPaths?.length ? settings.rlPaths : settings.rlPath ? [settings.rlPath] : [];

/** What is sent for a draft: trimmed, and with the fields that go together. */
export function toPatch(draft: Partial<AppSettings>): Partial<AppSettings> {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(draft)) {
    patch[key] = typeof value === "string" ? value.trim() : value;
  }
  const result = patch as Partial<AppSettings>;
  if (result.rlPaths) result.rlPath = result.rlPaths[0] ?? null;
  return result;
}

/**
 * Saves a draft and applies the parts of it that live outside the database:
 * the game's config file and the overlay window. Throws only when the settings
 * could not be saved; everything after that is reported as a warning.
 */
export async function saveSettingsDraft(
  saved: AppSettings,
  draft: Partial<AppSettings>,
): Promise<SaveWarning[]> {
  const patch = toPatch(draft);
  await setSettings(patch);

  const next = { ...saved, ...patch };
  const warnings: SaveWarning[] = [];

  // The file is only rewritten when what it says changed: touching it on every
  // save used to put the port back to 49123 for anyone using another one.
  if ("rlPaths" in patch || "port" in patch) {
    const paths = installPaths(next);
    if (paths.length > 0) {
      await configureRlIniAll(paths, next.port).catch(() => warnings.push("gameFile"));
    }
    if ("port" in patch) warnings.push("restartForPort");
  }

  if (Object.keys(patch).some((key) => key.startsWith("overlay") && !key.startsWith("overlayServer"))) {
    await applyOverlay(next, "overlayEnabled" in patch).catch(() => warnings.push("overlay"));
  }
  return warnings;
}

async function applyOverlay(settings: AppSettings, toggled: boolean) {
  if (toggled) {
    // The window reads position, size and look from the settings just saved.
    await (settings.overlayEnabled ? createOverlayWindow() : destroyOverlayWindow());
    return;
  }
  const { visible } = await getOverlayWindowState();
  if (!visible) return;
  await updateOverlayOpacity(settings.overlayOpacity ?? 0.75);
  await updateOverlaySize(settings.overlayWidth ?? 420, settings.overlayHeight ?? 320);
  await updateOverlayPosition(settings.overlayPositionX ?? 40, settings.overlayPositionY ?? 80);
  await setOverlayClickthrough(settings.overlayClickthrough ?? true);
  await notifyOverlaySettingsChanged();
}
