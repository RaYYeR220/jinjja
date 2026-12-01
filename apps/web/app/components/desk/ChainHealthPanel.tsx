"use client";

import { useEffect, useState } from "react";
import { DeskError, getJson } from "@/lib/desk";
import { humanDuration, timeOf } from "@/lib/format";
import type { ChainHealth } from "@/lib/types";
import { Pill } from "../Verdict";

const px = (n: number) => (n >= 100 ? n.toFixed(2) : n.toFixed(5));

/** Risk inputs the trader reads before holding inventory: can positions leave the chain, are the reference feeds fresh. */
export function ChainHealthPanel() {
  const [h, setH] = useState<ChainHealth | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let alive = true;
    let t: ReturnType<typeof setInterval> | undefined;
    const load = () =>
      getJson<ChainHealth>("/api/health/chain")
        .then((x) => alive && setH(x))
        .catch((e: unknown) => {
          // A desk without this endpoint: stop asking and hide the panel.
          if (e instanceof DeskError && e.status === 404) {
            if (t) clearInterval(t);
            if (alive) setGone(true);
          }
        });
    void load();
    t = setInterval(load, 60_000);
    return () => {
      alive = false;
      if (t) clearInterval(t);
    };
  }, []);
  if (gone) return null;
  return (
    <section className="panel" aria-labelledby="health-title">
      <header className="panel-head">
        <h2 id="health-title" className="panel-title">
          Chain health
        </h2>
        <span className="faint small">risk inputs the trader reads</span>
      </header>
      {!h ? (
        <p className="empty">Reading HSK Chain…</p>
      ) : (
        <>
          <div className="health-line">
            <span className="small">Exit routes</span>
            {h.ccip.cursed === true ? <Pill tone="warn">CCIP cursed</Pill> : h.ccip.cursed === false ? <Pill tone="ok">CCIP open</Pill> : <Pill>CCIP unknown</Pill>}
          </div>
          <p className="small muted">{h.ccip.note}</p>
          <ul className="inline-list small">
            {h.ccip.lanes.map((l) => (
              <li key={l.name}>
                <span className="faint">lane </span>
                {l.name}: <span className="mono">{l.supported === null ? "unknown" : l.supported ? "configured" : "none"}</span>
              </li>
            ))}
          </ul>
          <h3 className="sub-title">Reference feeds (APRO)</h3>
          <ul className="inline-list small">
            {h.feeds.map((f) => (
              <li key={f.pair}>
                {f.pair} <span className={`mono ${f.stale ? "tone-warn" : ""}`}>{f.price === null ? "—" : px(f.price)}</span>
                {f.ageSec !== null && <span className="faint"> · {humanDuration(f.ageSec)} old</span>}
                {f.stale && <span className="tone-warn"> · stale</span>}
              </li>
            ))}
          </ul>
          <p className="faint small health-at">read at {timeOf(h.at)}</p>
        </>
      )}
    </section>
  );
}
