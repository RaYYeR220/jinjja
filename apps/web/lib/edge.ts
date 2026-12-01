import type { Signal } from "./types";

export interface Edge {
  judged: number;
  right: number;
  hit: number;
  coin: number;
}

/**
 * Hit rate vs a coin flip on the same windows, from judged calls (start/end ticks and thresholds the
 * book wrote on chain). Same rule the trader applies: a coin flip is right with
 * p = ½·[move ≥ t] + ½·[−move ≥ t].
 */
export function edgeOf(signals: Signal[], seller: string): Edge {
  const rows = signals.filter((s) => s.seller === seller && (s.outcome === "right" || s.outcome === "wrong") && s.startTick !== null && s.endTick !== null);
  if (!rows.length) return { judged: 0, right: 0, hit: 0, coin: 0 };
  const right = rows.filter((r) => r.outcome === "right").length;
  const coin =
    rows.reduce((acc, r) => {
      const move = (r.endTick as number) - (r.startTick as number);
      return acc + (move >= r.thresholdBps ? 0.5 : 0) + (-move >= r.thresholdBps ? 0.5 : 0);
    }, 0) / rows.length;
  return { judged: rows.length, right, hit: right / rows.length, coin };
}

/** Bond the book locks when a call is sealed: price × max sales × 125%. */
export const bondLockedUsd = (s: Pick<Signal, "priceUsd" | "maxSales">) => (s.priceUsd * s.maxSales * 125) / 100;
