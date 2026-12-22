import { describe, expect, it } from "vitest";
import { clampToScreen, cornerAt, cornerPosition, CORNERS } from "./overlayPlacement";

const overlay = { width: 420, height: 320 };

describe("overlay placement", () => {
  it("keeps every corner on screen for any monitor", () => {
    for (const screen of [
      { width: 1920, height: 1080 },
      { width: 3840, height: 2160 },
      { width: 1366, height: 768 },
    ]) {
      for (const corner of CORNERS) {
        const point = cornerPosition(corner, overlay, screen);
        expect(point).toEqual(clampToScreen(point, overlay, screen));
        expect(cornerAt(point, overlay, screen)).toBe(corner);
      }
    }
  });

  it("recognizes a hand-placed overlay as no corner", () => {
    expect(cornerAt({ x: 700, y: 300 }, overlay, { width: 1920, height: 1080 })).toBeNull();
  });

  it("does not push an overlay larger than the screen off it", () => {
    expect(clampToScreen({ x: -50, y: 900 }, overlay, { width: 400, height: 300 })).toEqual({ x: 0, y: 0 });
  });
});
