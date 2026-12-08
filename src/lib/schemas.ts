import { z } from "zod";

const emptyStringToNull = (value: unknown) => {
  if (typeof value === "string" && value.trim() === "") {
    return null;
  }

  return value;
};

export const settingsSchema = z.object({
  playerName: z.string(),
  autoStart: z.boolean(),
  rlPath: z.preprocess(emptyStringToNull, z.string().nullable()),
  rlPaths: z.array(z.string()),
  platform: z.preprocess(
    emptyStringToNull,
    z.enum(["steam", "epic"]).nullable(),
  ),
  activePlatform: z
    .enum(["steam", "epic"])
    .nullable()
    .default(null)
    .transform((value) => value ?? null),
  defaultMatchType: z.enum([
    "ranked",
    "casual",
    "tournament",
    "training",
    "other",
  ]),
  sessionGapMinutes: z.number().int().min(5).max(120),
  kickoffGoalThresholdSeconds: z.number().int().min(1).max(20),
  warnOnProfileMismatch: z.boolean(),
  autoSwitchProfileOnExactMatch: z.boolean(),
  autoSyncOnMatchEnd: z.boolean(),
  promptFocusEnabled: z.boolean(),
  promptTimeoutSecs: z.number().int().min(5).max(120),
  promptOnlyWhenGameRunning: z.boolean(),
  moodPromptEnabled: z.boolean(),
  trainingTrackingEnabled: z.boolean(),
});

export type SettingsFormInput = z.input<typeof settingsSchema>;
export type SettingsFormValues = z.infer<typeof settingsSchema>;

export const iniSettingsSchema = z.object({
  port: z.number().int().min(1).max(65535),
});

export type IniSettingsFormValues = z.infer<typeof iniSettingsSchema>;
