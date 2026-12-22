// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { motionValue } from "motion/react";
import type { ReactNode } from "react";
import { afterEach, expect, it } from "vitest";
import { StoryContext, useAfter, type StoryApi } from "./context";
import { useClockValue } from "./useClockValue";

afterEach(cleanup);

it("does not take the time of the slide before for its own", () => {
  // The player puts the clock back right after the first render of a slide.
  const clock = motionValue(11);
  const view = renderHook(() => ({ after: useAfter(6), second: useClockValue(Math.floor) }), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <StoryContext.Provider value={{ clock } as unknown as StoryApi}>{children}</StoryContext.Provider>
    ),
  });
  expect(view.result.current).toEqual({ after: false, second: 0 });

  act(() => clock.set(0));
  act(() => clock.set(2.5));
  expect(view.result.current).toEqual({ after: false, second: 2 });
  act(() => clock.set(6.1));
  expect(view.result.current).toEqual({ after: true, second: 6 });
});
