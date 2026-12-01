"use client";

import { useEffect, useState } from "react";
import { getJson } from "@/lib/desk";
import type { MarketSnapshot } from "@/lib/types";

const px = (n: number | undefined) => (n === undefined || !Number.isFinite(n) ? "—" : n >= 100 ? n.toFixed(2) : n.toFixed(5));

/** The HSKSwap pools the book judges on: pool TWAP vs the reference market. */
export function MarketsStrip() {
  const [m, setM] = useState<MarketSnapshot[] | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      getJson<MarketSnapshot[]>("/api/markets")
        .then((x) => alive && setM(x))
        .catch(() => undefined);
    void load();
    const t = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  if (!m?.length) return null;
  return (
    <ul className="markets" aria-label="HSKSwap pools, 5-minute TWAP">
      <li className="markets-label faint small">HSKSwap 5-min TWAP</li>
      {m.map((x) => (
        <li key={x.market} className="market">
          <span className="market-pair">{x.market}</span>
          <span className="mono">{px(x.twapPrice)}</span>
          {x.gapBps !== undefined && (
            <span className="faint small mono" title={`reference ${px(x.refPrice)}`}>
              {x.gapBps > 0 ? "+" : ""}
              {x.gapBps} bps vs ref
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
