import { useEffect, useRef, useState } from "react";
import { useStory } from "./context";

/** A value worked out from the clock; renders only when it changes. */
export function useClockValue<T extends string | number>(read: (time: number) => T): T {
  const { clock } = useStory();
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  });
  // A slide opens at zero; the clock is put back right after this render.
  const [value, setValue] = useState(() => read(0));
  useEffect(() => clock.on("change", (time) => setValue(latest.current(time))), [clock]);
  return value;
}
