/** Types for the hero object (pool-field.js, vanilla canvas + DOM). */

export interface FieldSwap {
  usdt: number;
  side: "buy" | "sell";
  tick: number;
  /** ISO time */
  time: string;
  tx: string;
  block?: number;
}

export interface FieldPool {
  pair: string;
  pool?: string;
  tvlUsd: number;
  priceUsdt: number;
  swaps: FieldSwap[];
}

export type FieldSettlement =
  | { kind: "kept"; sellerKeepsUsd: number; bondUnlocks: boolean }
  | { kind: "refunded"; refundWindowMin: number; minutesAfterVerdict: number }
  | { kind: "slashed"; refundWindowMin: number; paidToBuyerUsd: number };

export interface FieldCall {
  id: string;
  /** true for illustrative calls; the tag then says "sample call" */
  sample: boolean;
  seller: string;
  market: string;
  thresholdBps: number;
  horizonMin: number;
  priceUsd: number;
  bondUsdt: number;
  sealHash: string;
  direction: "up" | "down";
  startTick: number;
  endTick: number;
  moveBps?: number;
  /** ISO times of the two TWAP windows' ends */
  startAt: string;
  endAt: string;
  outcome: "right" | "wrong";
  settlement: FieldSettlement;
}

export interface FieldData {
  meta?: { source: string };
  pools: FieldPool[];
  calls: FieldCall[];
  heroSequence: string[];
}

export interface FieldState {
  call: FieldCall;
  t: number;
  step: number;
  phase: string;
  hspStage: number;
  buyP: number;
  revealP: number;
  clockLeft: number | null;
  slashP: number;
  verdict: boolean;
  alpha: number;
  mode: string;
  dotUsd: number;
}

export interface PoolFieldOptions {
  canvas: HTMLCanvasElement;
  band: HTMLElement;
  dock?: HTMLElement | null;
  overlay: HTMLElement;
  ceiling?: HTMLElement | null;
  data: FieldData;
  sequence?: string[];
  onState?: (s: FieldState) => void;
  reducedMotion?: boolean;
}

export class PoolField {
  constructor(opts: PoolFieldOptions);
  setData(data: FieldData, sequence?: string[]): void;
  playCall(call: FieldCall | string): void;
  addSwap(pair: string, swap: FieldSwap): void;
  layout(): void;
  destroy(): void;
}

export class CallTag {
  constructor(el: HTMLElement);
  render(s: FieldState): void;
}

export const PoolFieldTimeline: {
  TL: Record<string, number>;
  callPhase: (c: FieldCall, t: number) => Omit<FieldState, "call" | "alpha" | "mode" | "dotUsd">;
  callLength: (c: FieldCall) => number;
  fmt: Record<string, (v: never) => string>;
};
