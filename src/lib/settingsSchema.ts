import type { AppSettings } from "./types";

export type SettingKey = keyof AppSettings;

export const SETTINGS_SECTIONS = [
  "game",
  "matches",
  "mood",
  "overlay",
  "streaming",
  "mmr",
  "profiles",
  "cloud",
  "data",
  "app",
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Section names that older links, notifications and docs still use. */
const SECTION_ALIASES: Record<string, SettingsSection> = { general: "app", tracker: "mmr" };

export function resolveSection(value: string | null): SettingsSection {
  if (!value) return "game";
  if ((SETTINGS_SECTIONS as readonly string[]).includes(value)) return value as SettingsSection;
  return SECTION_ALIASES[value] ?? "game";
}

/** Inclusive limits, the same ones Rust clamps to. */
export const SETTING_RANGES: Partial<Record<SettingKey, { min: number; max: number }>> = {
  port: { min: 1, max: 65535 },
  sessionGapMinutes: { min: 5, max: 120 },
  kickoffGoalThresholdSeconds: { min: 1, max: 20 },
  promptTimeoutSecs: { min: 5, max: 120 },
  weeklyGoalMatches: { min: 0, max: 200 },
  weeklyGoalWins: { min: 0, max: 200 },
  trackerRefreshIntervalMin: { min: 5, max: 1440 },
  overlayWidth: { min: 240, max: 1000 },
  overlayHeight: { min: 160, max: 900 },
};

/**
 * Every setting that has a row on the page, by section. Drives the search box
 * and tells the save bar where to take someone whose value is not valid.
 * A row's texts live in `settings:form.rows.<key>`.
 */
export const SETTINGS_ROWS: Record<SettingsSection, readonly string[]> = {
  game: ["playerName", "rlPaths", "platform", "port"],
  matches: [
    "defaultMatchType",
    "sessionGapMinutes",
    "kickoffGoalThresholdSeconds",
    "trainingTrackingEnabled",
    "weeklyGoalMatches",
    "weeklyGoalWins",
  ],
  mood: [
    "moodPromptEnabled",
    "promptInGame",
    "promptFocusEnabled",
    "promptTimeoutSecs",
    "promptOnlyWhenGameRunning",
  ],
  overlay: [
    "overlayEnabled",
    "overlayPlacement",
    "overlayWidth",
    "overlayHeight",
    "overlayOpacity",
    "overlayFontScale",
    "overlayPackId",
    "overlayPlayerScope",
    "overlayElements",
    "overlayClickthrough",
  ],
  streaming: ["overlayServer"],
  mmr: ["mmrScraperEnabled", "manualMmr", "trackerApiKey", "rapidApiKey", "parsebotApiKey"],
  profiles: ["profiles", "warnOnProfileMismatch", "autoSwitchProfileOnExactMatch"],
  cloud: ["cloudSync", "autoSyncOnMatchEnd"],
  data: ["pastReplays", "pastBallchasing", "pastSeasons", "storage", "backups", "retention", "diagnostics"],
  app: ["language", "theme", "autoStart", "updates", "tour"],
};

export function sectionOfRow(row: string): SettingsSection {
  return (
    SETTINGS_SECTIONS.find((section) => SETTINGS_ROWS[section].includes(row)) ?? "game"
  );
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }
  // An emptied text field and a setting that was never filled are the same.
  return Object.is(a ?? "", b ?? "");
}

/** Keys of `draft` whose number is missing or out of range. */
export function invalidKeys(draft: Partial<AppSettings>): SettingKey[] {
  return (Object.keys(draft) as SettingKey[]).filter((key) => {
    const range = SETTING_RANGES[key];
    if (!range) return false;
    const value = draft[key];
    return (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < range.min ||
      value > range.max
    );
  });
}
