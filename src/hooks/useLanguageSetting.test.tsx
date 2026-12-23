// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { useLanguageSetting } from "./useLanguageSetting";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

it("saves the language on screen, and only when it is another one", async () => {
  let language = "es";
  invokeMock.mockImplementation(async (command: string, args?: { settings: { language: string } }) => {
    if (command === "set_settings_cmd" && args) language = args.settings.language;
    return command === "get_settings_cmd" ? { language } : null;
  });
  const saves = () => invokeMock.mock.calls.filter(([name]) => name === "set_settings_cmd");

  await act(() => i18n.changeLanguage("es"));
  const client = new QueryClient();
  renderHook(() => useLanguageSetting(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(client.getQueryData(["settings"])).toBeDefined());
  expect(saves()).toHaveLength(0);

  await act(() => i18n.changeLanguage("en-US"));
  await waitFor(() => expect(language).toBe("en"));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(saves()).toHaveLength(1);
  // The English texts load on their own; ending before them fails the run.
  await waitFor(() => expect(i18n.hasResourceBundle("en", "recap")).toBe(true));
});
