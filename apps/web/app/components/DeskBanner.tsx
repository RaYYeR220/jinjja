"use client";

import { usePathname } from "next/navigation";
import { DESK_URL } from "@/lib/desk";
import { useDesk } from "@/lib/useDesk";

/** Honest status line when the desk is not answering. */
export function DeskBanner() {
  const { state, error } = useDesk();
  const path = usePathname();
  // The landing hero falls back to its labelled sample on its own; the live sections say so below the fold.
  if (!error || path === "/") return null;
  return (
    <div className="banner" role="status">
      <span className="dot dot-danger" aria-hidden />
      {state ? "Lost the desk for a moment; showing the last state it sent." : "The desk is not answering yet."}{" "}
      <span className="mono faint">
        {DESK_URL} · {error}
      </span>
    </div>
  );
}
