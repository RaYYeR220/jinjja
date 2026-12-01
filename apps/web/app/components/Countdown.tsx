"use client";

import { clockDuration } from "@/lib/format";
import { useDeskNow } from "@/lib/useDesk";

/** Ticks down to a desk-clock unix time. */
export function Countdown({ to, done = "now" }: { to: number; done?: string }) {
  const now = useDeskNow();
  if (now === null) return <span className="mono">··:··</span>;
  const left = to - now;
  return <span className="mono">{left > 0 ? clockDuration(left) : done}</span>;
}
