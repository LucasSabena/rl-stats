const MAX_BALLS = 240;

/** Balls on the pitch, and how many goals each one stands for. */
export function ballsFor(goals: number): { balls: number; each: number } {
  const each = Math.max(1, Math.ceil(goals / MAX_BALLS));
  return { balls: Math.ceil(goals / each), each };
}
