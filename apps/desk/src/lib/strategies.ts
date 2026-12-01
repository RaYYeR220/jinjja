import type { Snapshot } from "./markets.ts";

/**
 * Calibration (WHSK/USDT pool, 101 h of on-chain 5-minute TWAPs, Dec 1 2026): the pool sits still
 * and then jumps when it is pulled back toward the wider market. |move| ≥ 1 tick happens in 20% of
 * 30-minute windows, 42% of 2-hour windows and 58% of 4-hour windows; the 90th percentile is 4, 30
 * and 41 ticks. So calls use 1–4 h horizons and small thresholds, and the edge worth selling is
 * timing that pull-back, not predicting the wider market.
 */
export interface CallProposal {
  marketId: number;
  direction: 1 | -1;
  /** Minimum move of the pool's 5-minute TWAP, in ticks (≈ bps), for the call to count as right. */
  thresholdBps: number;
  saleWindowSec: number;
  horizonSec: number;
  /** Price per call in USD (paid through HSP). */
  priceUsd: number;
  maxSales: number;
  /** 0..1, the seller's own stated confidence (public on the teaser). */
  confidence: number;
  /** Facts the call is based on (numbers only; the seller's voice is layered on top). */
  basis: string;
}

export interface SellerStrategy {
  key: "gap" | "drift" | "fade" | "loud";
  name: string;
  /** Markets this seller trades, by id. */
  markets: number[];
  propose(s: Snapshot): CallProposal | null;
}

const bps = (a: number, b: number) => ((a - b) / b) * 10_000;
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
const std = (xs: number[]) => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** Gap: the wider market moved in the last hour and the HSKSwap pool has not followed yet. */
export const gap: SellerStrategy = {
  key: "gap",
  name: "Gap",
  markets: [0],
  propose(s) {
    if (s.closes.length < 61 || s.twapPrice1hAgo === undefined) return null;
    const refMove = bps(s.closes[s.closes.length - 1]!, s.closes[s.closes.length - 61]!);
    const poolMove = bps(s.twapPrice, s.twapPrice1hAgo);
    const lag = refMove - poolMove;
    if (Math.abs(lag) < 15) return null;
    return {
      marketId: s.market.id,
      direction: lag > 0 ? 1 : -1,
      thresholdBps: clamp(Math.round(Math.abs(lag) / 6), 2, 10),
      saleWindowSec: 900,
      horizonSec: 7200,
      priceUsd: 0.1,
      maxSales: 2,
      confidence: clamp(Math.abs(lag) / 80, 0.4, 0.8),
      basis: `Gate ${s.market.gatePair} ${refMove >= 0 ? "+" : ""}${refMove.toFixed(0)} bps in 1 h, pool TWAP ${poolMove >= 0 ? "+" : ""}${poolMove.toFixed(0)} bps (lag ${lag.toFixed(0)})`,
    };
  },
};

/** Drift: rides the last hour of momentum on the reference tape. */
export const drift: SellerStrategy = {
  key: "drift",
  name: "Drift",
  markets: [0],
  propose(s) {
    if (s.closes.length < 61) return null;
    const ret = bps(s.closes[s.closes.length - 1]!, s.closes[s.closes.length - 61]!);
    if (Math.abs(ret) < 30) return null;
    return {
      marketId: s.market.id,
      direction: ret > 0 ? 1 : -1,
      thresholdBps: 3,
      saleWindowSec: 900,
      horizonSec: 10_800,
      priceUsd: 0.08,
      maxSales: 2,
      confidence: clamp(Math.abs(ret) / 150, 0.35, 0.7),
      basis: `Gate ${s.market.gatePair} moved ${ret >= 0 ? "+" : ""}${ret.toFixed(0)} bps in 60 min`,
    };
  },
};

/** Fade: bets that a stretched price snaps back toward its 2-hour mean. */
export const fade: SellerStrategy = {
  key: "fade",
  name: "Fade",
  markets: [0],
  propose(s) {
    if (s.closes.length < 100) return null;
    const window = s.closes.slice(-120);
    const m = mean(window);
    const sd = std(window);
    const last = window[window.length - 1]!;
    if (sd === 0) return null;
    const z = (last - m) / sd;
    if (Math.abs(z) < 1.8) return null;
    return {
      marketId: s.market.id,
      direction: z > 0 ? -1 : 1,
      thresholdBps: 2,
      saleWindowSec: 900,
      horizonSec: 10_800,
      priceUsd: 0.05,
      maxSales: 2,
      confidence: clamp(Math.abs(z) / 4, 0.3, 0.65),
      basis: `last ${last} is ${z.toFixed(2)}σ from the 2-hour mean ${m.toPrecision(5)}`,
    };
  },
};

/**
 * Loudmouth: the tip-room archetype. Always has a call, always "sure", priciest, short horizon and
 * a big target, direction from the last two candles. The bond keeps it honest whether it likes it or not.
 */
export const loud: SellerStrategy = {
  key: "loud",
  name: "Loudmouth",
  markets: [0],
  propose(s) {
    if (s.closes.length < 2) return null;
    const a = s.closes[s.closes.length - 2]!;
    const b = s.closes[s.closes.length - 1]!;
    return {
      marketId: s.market.id,
      direction: b >= a ? 1 : -1,
      thresholdBps: 15,
      saleWindowSec: 900,
      horizonSec: 3600,
      priceUsd: 0.2,
      maxSales: 1,
      confidence: 0.95,
      basis: `last candle ${b >= a ? "green" : "red"}`,
    };
  },
};

export const STRATEGIES: SellerStrategy[] = [gap, drift, fade, loud];
