export interface Size {
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}
export type Corner = "topLeft" | "topRight" | "bottomLeft" | "bottomRight";

export const CORNERS: readonly Corner[] = ["topLeft", "topRight", "bottomLeft", "bottomRight"];

/** Keeps the whole overlay on the screen. */
export function clampToScreen(point: Point, overlay: Size, screen: Size): Point {
  const fit = (value: number, size: number, limit: number) =>
    Math.round(Math.min(Math.max(value, 0), Math.max(limit - size, 0)));
  return { x: fit(point.x, overlay.width, screen.width), y: fit(point.y, overlay.height, screen.height) };
}

/** Where the overlay goes for each corner, whatever the monitor and its size. */
export function cornerPosition(corner: Corner, overlay: Size, screen: Size): Point {
  const margin = Math.round(screen.height * 0.022);
  return clampToScreen(
    {
      x: corner.endsWith("Left") ? margin : screen.width - overlay.width - margin,
      y: corner.startsWith("top") ? margin : screen.height - overlay.height - margin,
    },
    overlay,
    screen,
  );
}

export function cornerAt(point: Point, overlay: Size, screen: Size): Corner | null {
  return (
    CORNERS.find((corner) => {
      const target = cornerPosition(corner, overlay, screen);
      return Math.abs(target.x - point.x) <= 4 && Math.abs(target.y - point.y) <= 4;
    }) ?? null
  );
}
