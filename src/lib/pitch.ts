/**
 * The pitch seen from above, in game units, with the blue goal on the left.
 * The game measures x across the pitch and y along it, towards orange.
 */
export const HALF_LENGTH = 5120;
export const HALF_WIDTH = 4096;
export const CORNER = 1152;
export const GOAL_DEPTH = 880;
export const GOAL_HALF_WIDTH = 893;
export const GOAL_HEIGHT = 643;
export const CEILING = 2044;
export const CENTER_CIRCLE = 920;

export const VIEW = { x: -6160, y: -4256, width: 12320, height: 8512 };

export const OUTLINE: [number, number][] = [
  [HALF_LENGTH - CORNER, -HALF_WIDTH],
  [HALF_LENGTH, CORNER - HALF_WIDTH],
  [HALF_LENGTH, HALF_WIDTH - CORNER],
  [HALF_LENGTH - CORNER, HALF_WIDTH],
  [CORNER - HALF_LENGTH, HALF_WIDTH],
  [-HALF_LENGTH, HALF_WIDTH - CORNER],
  [-HALF_LENGTH, CORNER - HALF_WIDTH],
  [CORNER - HALF_LENGTH, -HALF_WIDTH],
];

/** Boost on the floor, as `[along, across]`; the other half is its mirror. */
const HALF_PADS: [number, number][] = [
  [-4240, 0], [-4184, -1792], [-4184, 1792], [-3308, -940], [-3308, 940], [-2816, 0],
  [-2484, -3584], [-2484, 3584], [-2300, -1788], [-2300, 1788], [-1036, -2048],
  [-1036, 2048], [-1024, 0], [0, -1024],
];
export const SMALL_PADS = HALF_PADS.flatMap(([along, across]): [number, number][] => [
  [along, across],
  [-along, -across],
]);
export const BIG_PADS: [number, number][] = [
  [0, -3584], [0, 3584], [-4096, -3072], [-4096, 3072], [4096, -3072], [4096, 3072],
];

/** Modes played on another pitch: these positions would land nowhere. */
export function hasOtherPitch(arena: string | null): boolean {
  return /^(hoops|shattershot|throwback)/i.test(arena ?? "");
}
