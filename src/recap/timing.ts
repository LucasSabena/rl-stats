/**
 * Choreography shared by the 3D scenes and the numbers written over them, so
 * the counter goes up exactly when the car goes through the ring.
 */
const clamp = (value: number) => Math.min(1, Math.max(0, value));
export const easeOut = (t: number) => 1 - (1 - clamp(t)) ** 3;
export const easeInOut = (t: number) => {
  const x = clamp(t);
  return x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
};

/** Long streaks do not get one ring per win: nobody watches 40 of them. */
const MAX_RINGS = 22;
export const RINGS_START = 1.2;

export const ringsOf = (streak: number) => Math.min(streak, MAX_RINGS);
export const ringGap = (streak: number) => Math.min(0.62, 6 / ringsOf(streak));
export const ringTime = (ring: number, streak: number) => RINGS_START + ring * ringGap(streak);

export function winsAt(time: number, streak: number): number {
  const passed = Math.floor((time - RINGS_START) / ringGap(streak)) + 1;
  const rings = ringsOf(streak);
  if (passed <= 0) return 0;
  return passed >= rings ? streak : Math.round((passed / rings) * streak);
}

const MMR_START = 0.9;
const MMR_SECONDS = 5.2;
export const mmrProgress = (time: number) => easeInOut((time - MMR_START) / MMR_SECONDS);

const YEAR_START = 0.5;
const YEAR_SECONDS = 4.6;
/** 0 on January 1st, 1 on December 31st. */
export const yearProgress = (time: number) => easeInOut((time - YEAR_START) / YEAR_SECONDS);

/** From letting go of the boost until the screen changes. */
export const LAUNCH_SECONDS = 1.15;
