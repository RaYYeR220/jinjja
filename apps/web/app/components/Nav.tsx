"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useDesk } from "@/lib/useDesk";

const LINKS = [
  { href: "/app", label: "Desk" },
  { href: "/agents", label: "Agents" },
  { href: "/proof", label: "Proof" },
];

export function Nav() {
  const path = usePathname();
  const { live, state } = useDesk();
  // The landing's hero carries its own nav.
  if (path === "/") return null;
  return (
    <header className="nav">
      <div className="nav-inner">
        <Link href="/" className="wordmark" aria-label="Jinjja home">
          Jinjja <span className="wordmark-ko" lang="ko">진짜</span>
        </Link>
        <nav className="nav-links" aria-label="Main">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} className={`nav-link ${path === l.href || path.startsWith(`${l.href}/`) ? "is-active" : ""}`}>
              {l.label}
            </Link>
          ))}
        </nav>
        <span className="nav-live" title={live ? "Live event stream connected" : "Event stream not connected"}>
          <span className={`dot ${live ? "dot-ok" : state ? "dot-warn" : "dot-off"}`} aria-hidden />
          <span className="nav-live-label">{live ? "live" : "offline"}</span>
        </span>
      </div>
    </header>
  );
}
