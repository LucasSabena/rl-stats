import { describe, expect, it } from "vitest";
import { carName } from "./carNames";

describe("carName", () => {
  it("names the cars of the game", () => {
    expect(carName("body_octane")).toBe("Octane");
    expect(carName("body_grain")).toBe("Fennec");
    expect(carName("body_musclecar")).toBe("Dominus");
  });

  it("keeps a car newer than the list readable", () => {
    expect(carName("body_next_season_car")).toBe("Next Season Car");
  });

  it("says nothing when the match did not record a car", () => {
    expect(carName(null)).toBeNull();
    expect(carName(undefined)).toBeNull();
    expect(carName("")).toBeNull();
  });
});
