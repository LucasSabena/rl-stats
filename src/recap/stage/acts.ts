import type { SlideId } from "../story";
import type { Act, World } from "./Stage";
import { bounce, donuts, goals, calendar, quiet } from "./acts/field";
import { kickoff, mmr, streak, time } from "./acts/road";
import { final, mates, match, style } from "./acts/show";

export const ACTS: Record<SlideId, (world: World) => Act> = {
  kickoff,
  time,
  calendar,
  seasons: bounce,
  goals,
  style,
  mates,
  arenas: donuts,
  streak,
  mmr,
  mood: quiet,
  match,
  final,
};
