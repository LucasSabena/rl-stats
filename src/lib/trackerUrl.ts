import type { TrackerPlatform } from "./types";

export const TRACKER_PLATFORMS: { value: TrackerPlatform; label: string }[] = [
  { value: "epic", label: "Epic Games" },
  { value: "steam", label: "Steam" },
  { value: "psn", label: "PlayStation" },
  { value: "xbl", label: "Xbox" },
  { value: "switch", label: "Nintendo Switch" },
];

/** Reads platform and user out of a pasted Tracker Network profile link. */
export function parseTrackerUrl(
  url: string,
): { platform: TrackerPlatform; username: string } | null {
  const match = url
    .trim()
    .match(
      /rocketleague\.tracker\.network\/rocket-league\/profile\/(epic|steam|psn|xbl|switch)\/([^/\s?#]+)/i,
    );
  if (!match) return null;
  return {
    platform: match[1].toLowerCase() as TrackerPlatform,
    username: decodeURIComponent(match[2]),
  };
}

export function trackerUrl(
  platform: string | null | undefined,
  username: string | null | undefined,
): string | null {
  const user = username?.trim();
  if (!user) return null;
  return `https://rocketleague.tracker.network/rocket-league/profile/${platform || "epic"}/${encodeURIComponent(user)}/overview`;
}
