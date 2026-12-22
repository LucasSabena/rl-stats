import type { Mix } from "./audio";
import type { SlideId } from "./story";

export interface Palette {
  /** Sky, fog and page background: the whole screen is this color. */
  sky: string;
  floor: string;
  line: string;
  /** Text over the sky, and its quieter version. */
  ink: string;
  soft: string;
  /** Buttons and highlights. */
  pop: string;
  popInk: string;
  car: string;
  stripe: string;
}

export interface Look {
  palette: Palette;
  mix: Mix;
  /** Seconds before moving on by itself; 0 waits for the player. */
  seconds: number;
}

/** Every year keeps its color, whichever other years are around. */
const COVERS = ["#1f3bff", "#7a2bf0", "#0f9d56", "#e02349", "#0b7fc4"];
export const coverOf = (year: number) =>
  COVERS[(((year - 2026) % COVERS.length) + COVERS.length) % COVERS.length];

const WHITE = "#ffffff";
const NIGHT = "#0b1033";

const blue: Palette = {
  sky: "#1f3bff",
  floor: "#1a33e6",
  line: "#7d90ff",
  ink: WHITE,
  soft: "#d3dbff",
  pop: "#ff8a1f",
  popInk: "#1d0d00",
  car: "#ff7a12",
  stripe: WHITE,
};
const orange: Palette = {
  sky: "#ff7d1a",
  floor: "#f7700c",
  line: "#ffc08a",
  ink: "#220d00",
  soft: "#4f2200",
  pop: "#1f3bff",
  popInk: WHITE,
  car: "#1f49ff",
  stripe: WHITE,
};
const night: Palette = {
  sky: "#0d1440",
  floor: "#111a52",
  line: "#3a49a8",
  ink: WHITE,
  soft: "#b9c3f5",
  pop: "#ffd23f",
  popInk: "#201600",
  car: "#ffd23f",
  stripe: "#0d1440",
};
const pitch: Palette = {
  sky: "#13b765",
  floor: "#10a95c",
  line: "#8ff0be",
  ink: "#03210f",
  soft: "#06401f",
  pop: "#03210f",
  popInk: WHITE,
  car: WHITE,
  stripe: "#13b765",
};
const violet: Palette = {
  sky: "#7a3bff",
  floor: "#6d2ff0",
  line: "#b697ff",
  ink: WHITE,
  soft: "#e6dbff",
  pop: "#ffe04a",
  popInk: "#221a00",
  car: "#ffe04a",
  stripe: "#2b0f66",
};
const yellow: Palette = {
  sky: "#ffcf26",
  floor: "#f9c412",
  line: "#fff0b0",
  ink: "#211700",
  soft: "#574000",
  pop: "#211700",
  popInk: "#ffcf26",
  car: "#1f49ff",
  stripe: WHITE,
};
const red: Palette = {
  sky: "#f42a4c",
  floor: "#e51f41",
  line: "#ff97a8",
  ink: WHITE,
  soft: "#ffdbe1",
  pop: WHITE,
  popInk: "#6d0016",
  car: "#1b1440",
  stripe: "#ffcf26",
};
const cyan: Palette = {
  sky: "#16c5d8",
  floor: "#0fb6c9",
  line: "#a4f1f8",
  ink: "#00232a",
  soft: "#03454f",
  pop: "#00232a",
  popInk: WHITE,
  car: "#ff5b7a",
  stripe: WHITE,
};

export const LOOKS: Record<SlideId, Look> = {
  kickoff: { palette: blue, mix: { pad: 1 }, seconds: 0 },
  time: { palette: orange, mix: { pad: 0.7, beat: 0.8, bass: 0.7 }, seconds: 10 },
  calendar: { palette: night, mix: { pad: 1, bass: 0.6, beat: 0.35 }, seconds: 14 },
  seasons: { palette: { ...night, sky: "#141033", floor: "#1a1544", line: NIGHT }, mix: { pad: 0.8, beat: 0.7, bass: 0.8 }, seconds: 10 },
  goals: { palette: pitch, mix: { pad: 0.6, beat: 1, bass: 1, lead: 1 }, seconds: 12 },
  style: { palette: violet, mix: { pad: 0.6, beat: 0.8, bass: 0.9 }, seconds: 11 },
  mates: { palette: yellow, mix: { pad: 0.5, beat: 0.9, bass: 0.9, lead: 0.55 }, seconds: 11 },
  arenas: { palette: { ...night, sky: "#0c1c2e", floor: "#0f2439" }, mix: { pad: 0.8, beat: 0.8, bass: 0.9 }, seconds: 11 },
  streak: { palette: red, mix: { pad: 0.4, beat: 1, bass: 1, lead: 1 }, seconds: 12 },
  mmr: { palette: { ...blue, sky: "#2415a8", floor: "#1d1090", line: "#6b5cff" }, mix: { pad: 1, beat: 0.6, bass: 0.8, lead: 0.4 }, seconds: 12 },
  mood: { palette: cyan, mix: { pad: 1, bass: 0.5, beat: 0.5 }, seconds: 12 },
  match: { palette: orange, mix: { pad: 0.5, beat: 1, bass: 1, lead: 0.9 }, seconds: 11 },
  final: { palette: blue, mix: { pad: 0.7, beat: 0.9, bass: 0.9, lead: 0.9 }, seconds: 0 },
};
