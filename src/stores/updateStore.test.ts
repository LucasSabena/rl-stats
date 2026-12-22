import { beforeEach, describe, expect, it, vi } from "vitest";
import { classifyUpdateError, useUpdateStore } from "./updateStore";

const mocks = vi.hoisted(() => ({ checkForUpdate: vi.fn(), restartApp: vi.fn() }));
vi.mock("@/lib/api", () => mocks);

type Progress = (event: { event: string; data: Record<string, number> }) => void;

function release(version = "5.0.0") {
  return {
    version,
    body: "- Algo nuevo",
    download: vi.fn(async (onEvent: Progress) => {
      onEvent({ event: "Started", data: { contentLength: 200 } });
      onEvent({ event: "Progress", data: { chunkLength: 50 } });
    }),
    install: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  };
}

const state = () => useUpdateStore.getState();

describe("updateStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUpdateStore.setState(useUpdateStore.getInitialState(), true);
  });

  it("downloads, installs and reopens the app from the notice", async () => {
    const update = release();
    mocks.checkForUpdate.mockResolvedValue(update);
    await state().check({ silent: true });
    expect(state()).toMatchObject({ phase: "available", version: "5.0.0" });

    const seen: (number | null)[] = [];
    const stop = useUpdateStore.subscribe((next) => seen.push(next.progress));
    await state().install();
    stop();
    expect(seen).toContain(25);
    expect(update.install).toHaveBeenCalledOnce();
    expect(mocks.restartApp).toHaveBeenCalledOnce();
  });

  it("asks once per version: a newer one shows up again", async () => {
    mocks.checkForUpdate.mockResolvedValue(release("5.0.0"));
    await state().check({ silent: true });
    state().dismiss();
    await state().check({ silent: true });
    expect(state().dismissed).toBe(true);

    mocks.checkForUpdate.mockResolvedValue(release("5.0.1"));
    await state().check({ silent: true });
    expect(state()).toMatchObject({ version: "5.0.1", dismissed: false });
  });

  it("does not bother anybody when the background check fails", async () => {
    mocks.checkForUpdate.mockRejectedValue(new Error("error sending request"));
    await state().check({ silent: true });
    expect(state()).toMatchObject({ phase: "idle", error: null });
    await state().check();
    expect(state()).toMatchObject({ phase: "error", error: { kind: "network" } });
  });

  it("does not install what was cancelled halfway", async () => {
    const update = release();
    let finish = () => {};
    update.download.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
    mocks.checkForUpdate.mockResolvedValue(update);
    await state().check({ silent: true });
    const installing = state().install();
    state().cancel();
    finish();
    await installing;
    expect(update.close).toHaveBeenCalledOnce();
    expect(update.install).not.toHaveBeenCalled();
    expect(state().phase).toBe("available");
  });

  it("can try again after a failed download", async () => {
    const broken = release();
    broken.download.mockRejectedValue(new Error("signature mismatch"));
    mocks.checkForUpdate.mockResolvedValue(broken);
    await state().check({ silent: true });
    await state().install();
    expect(state()).toMatchObject({ phase: "error", error: { kind: "signature" } });
    broken.download.mockResolvedValue(undefined);
    await state().install();
    expect(mocks.restartApp).toHaveBeenCalledOnce();
  });

  it("tells the causes apart", () => {
    expect(classifyUpdateError("404 Not Found")).toBe("unavailable");
    expect(classifyUpdateError("dns error")).toBe("network");
    expect(classifyUpdateError("boom")).toBe("unknown");
  });
});
