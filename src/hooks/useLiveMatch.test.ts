import { describe, expect, it } from "vitest";
import { matchSavedResult } from "./useLiveMatch";

describe("matchSavedResult", () => {
  it("reports wins and losses against the local team", () => {
    expect(matchSavedResult({ winner: 0, local_team_num: 0, status: "completed" })).toBe("win");
    expect(matchSavedResult({ winner: 1, local_team_num: 0, status: "completed" })).toBe("loss");
  });

  it("never labels a draw or a cancelled lobby as a loss", () => {
    expect(matchSavedResult({ winner: null, local_team_num: 0, status: "draw" })).toBe("draw");
    expect(matchSavedResult({ winner: null, local_team_num: 0, status: "cancelled" })).toBe(
      "cancelled",
    );
    // Older payloads without a status: no winner means nobody won.
    expect(matchSavedResult({ winner: null, local_team_num: 1, status: undefined })).toBe(
      "cancelled",
    );
  });

  it("stays neutral when the local team is unknown", () => {
    expect(matchSavedResult({ winner: 1, local_team_num: null, status: "completed" })).toBe(
      "saved",
    );
  });
});
