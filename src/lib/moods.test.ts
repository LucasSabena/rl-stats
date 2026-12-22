import { describe, expect, it } from "vitest";
import { MOOD_COLORS, MOODS, isMoodKey, moodLabelKey } from "./moods";

describe("moods", () => {
  it("exposes the five moods happiest-first", () => {
    expect(MOODS).toEqual(["very_happy", "happy", "neutral", "angry", "very_angry"]);
  });

  it("validates mood keys", () => {
    expect(isMoodKey("happy")).toBe(true);
    expect(isMoodKey("tilted")).toBe(false);
    expect(isMoodKey(null)).toBe(false);
    expect(isMoodKey(undefined)).toBe(false);
  });

  it("gives every mood its own color", () => {
    expect(new Set(MOODS.map((mood) => MOOD_COLORS[mood])).size).toBe(MOODS.length);
  });

  it("never labels an unrated match as neutral", () => {
    expect(moodLabelKey(null)).toBe("mood:unrated");
    expect(moodLabelKey("tilted")).toBe("mood:unrated");
    expect(moodLabelKey("happy")).toBe("mood:options.happy");
  });
});
