export type MoodKey = "very_happy" | "happy" | "neutral" | "angry" | "very_angry";

/** All rateable moods, happiest first. */
export const MOODS: MoodKey[] = ["very_happy", "happy", "neutral", "angry", "very_angry"];

export function isMoodKey(value: unknown): value is MoodKey {
  return typeof value === "string" && (MOODS as string[]).includes(value);
}

/** i18n key for the mood label (namespace `mood`). */
export function moodLabelKey(mood: string | null | undefined): string {
  if (isMoodKey(mood)) return `mood:options.${mood}`;
  return "mood:unrated";
}

/**
 * Face colors. Fixed on purpose: a face has to read the same in the light and
 * dark themes, over the game, and in the yearly recap.
 */
export const MOOD_COLORS: Record<MoodKey, string> = {
  very_happy: "#3ddc84",
  happy: "#a4dc4a",
  neutral: "#f5cd47",
  angry: "#ff9340",
  very_angry: "#ff5449",
};
