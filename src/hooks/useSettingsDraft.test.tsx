// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsDraftStore } from "@/stores/settingsDraftStore";
import { useUIStore } from "@/stores/uiStore";
import { useSettingsDraft } from "./useSettingsDraft";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

/** What the fake backend has stored, and which command should fail. */
let stored: Record<string, unknown>;
let failing: string | null;

const calls = (command: string) =>
  invokeMock.mock.calls.filter(([name]) => name === command).map(([, args]) => args);

beforeEach(() => {
  stored = {
    port: 5050,
    player_name: "Lucas",
    rl_path: "C:/RL",
    rl_paths: ["C:/RL"],
    session_gap_minutes: 30,
    overlay_enabled: false,
    overlay_opacity: 0.75,
  };
  failing = null;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (command: string, args?: { settings?: object }) => {
    if (command === failing) throw new Error("no");
    if (command === "set_settings_cmd") stored = { ...stored, ...args?.settings };
    if (command === "get_settings_cmd") return stored;
    if (command === "get_overlay_window_state") return { visible: false };
    return null;
  });
  useSettingsDraftStore.setState({ draft: {}, isSaving: false });
  useUIStore.setState({ toastQueue: [] });
});

afterEach(cleanup);

async function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = renderHook(() => useSettingsDraft(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(view.result.current.values).toBeDefined());
  return view.result;
}

describe("useSettingsDraft", () => {
  it("saves only what changed", async () => {
    const page = await open();
    act(() => page.current.change({ sessionGapMinutes: 45 }));
    expect(page.current.changed).toEqual(["sessionGapMinutes"]);

    await act(() => page.current.save());
    expect(calls("set_settings_cmd")).toEqual([{ settings: { session_gap_minutes: 45 } }]);
    expect(page.current.changed).toEqual([]);
    expect(page.current.values?.sessionGapMinutes).toBe(45);
    // The game's config file used to be rewritten, with the default port.
    expect(calls("configure_rl_ini_all_cmd")).toEqual([]);
  });

  it("is clean again when a value goes back to what it was", async () => {
    const page = await open();
    act(() => page.current.change({ playerName: "Otro" }));
    act(() => page.current.change({ playerName: "Lucas" }));
    expect(page.current.changed).toEqual([]);
  });

  it("does not send a value that is out of range", async () => {
    const page = await open();
    act(() => page.current.change({ port: 0 }));
    expect(page.current.invalid).toEqual(["port"]);
    await act(() => page.current.save());
    expect(calls("set_settings_cmd")).toEqual([]);
    expect(page.current.changed).toEqual(["port"]);
  });

  it("keeps the edits when saving fails", async () => {
    failing = "set_settings_cmd";
    const page = await open();
    act(() => page.current.change({ playerName: "Otro" }));
    await act(() => page.current.save());
    expect(page.current.values?.playerName).toBe("Otro");
    expect(page.current.changed).toEqual(["playerName"]);
    expect(page.current.isSaving).toBe(false);
    expect(useUIStore.getState().toastQueue[0]?.type).toBe("error");
  });

  it("keeps what is typed while a save is running", async () => {
    const page = await open();
    act(() => page.current.change({ playerName: "Otro" }));
    await act(async () => {
      const saving = page.current.save();
      page.current.change({ playerName: "Otro más" });
      await saving;
    });
    expect(page.current.values?.playerName).toBe("Otro más");
    expect(page.current.changed).toEqual(["playerName"]);
  });

  it("counts as saved even if the game file could not be written", async () => {
    failing = "configure_rl_ini_all_cmd";
    const page = await open();
    act(() => page.current.change({ port: 6000 }));
    await act(() => page.current.save());
    expect(calls("configure_rl_ini_all_cmd")).toHaveLength(1);
    expect(page.current.changed).toEqual([]);
    expect(useUIStore.getState().toastQueue.map((toast) => toast.type)).toContain("warning");
  });
});
