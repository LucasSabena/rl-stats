import { beforeEach, describe, expect, it, vi } from "vitest";
import rustSource from "../../../src-tauri/src/core/settings/mod.rs?raw";
import { getSettings, setSettings, SETTINGS_KEYS } from "./settings";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

/** Field names of `pub struct AppSettings` in the Rust source. */
function rustFields(): string[] {
  const start = rustSource.indexOf("pub struct AppSettings {");
  const body = rustSource.slice(start, rustSource.indexOf("\n}\n", start));
  return [...body.matchAll(/^ {4}pub (\w+):/gm)].map((match) => match[1]);
}

beforeEach(() => invokeMock.mockReset());

describe("settings contract", () => {
  it("maps every field of the Rust struct, and nothing else", () => {
    expect(rustFields().length).toBeGreaterThan(70);
    expect(Object.values(SETTINGS_KEYS).sort()).toEqual(rustFields().sort());
  });

  it("loads the fields that used to be dropped", async () => {
    invokeMock.mockResolvedValue({
      overlay_pack_id: "neon-circuit",
      chat_twitch_channel: "lucas",
      overlay_delay_seconds: 30,
      rl_path: "C:/RL",
    });
    const settings = await getSettings();
    expect(settings.overlayPackId).toBe("neon-circuit");
    expect(settings.chatTwitchChannel).toBe("lucas");
    expect(settings.overlayDelaySeconds).toBe(30);
    expect(settings.rlPaths).toEqual(["C:/RL"]);
    expect(settings.port).toBe(49123);
  });

  it("sends only what changed, keeping explicit nulls", async () => {
    invokeMock.mockResolvedValue(undefined);
    await setSettings({
      sessionGapMinutes: 45,
      trackerApiKey: null,
      rapidApiKey: "k",
      theme: undefined,
    });
    expect(invokeMock).toHaveBeenCalledWith("set_settings_cmd", {
      settings: { session_gap_minutes: 45, tracker_api_key: null, rapidapi_key: "k" },
    });
  });
});
