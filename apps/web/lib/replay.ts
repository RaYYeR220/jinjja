import replay from "@/data/replay.json";

export interface ReplaySeller {
  seller: string;
  calls: number;
  right: number;
  hitRate: number;
  coinFlipHitRate: number;
  buyerCostTipRoomUsd: number;
  buyerCostJinjjaUsd: number;
  refundedUsd: number;
}

export interface ReplaySummary {
  hours: number;
  from: string;
  to: string;
  pool: string;
  chainId: number;
  reference: string;
  rule: string;
  calls: number;
  right: number;
  wrong: number;
  tipRoomUsd: number;
  jinjjaUsd: number;
  refundedUsd: number;
  sellers: ReplaySeller[];
}

const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 1e6) / 1e6;

/** Everything the landing says about the replay is computed here from replay.json. */
export function replaySummary(): ReplaySummary {
  const sellers = replay.sellers as ReplaySeller[];
  const calls = sum(sellers.map((s) => s.calls));
  const right = sum(sellers.map((s) => s.right));
  return {
    hours: replay.source.hours,
    from: replay.source.from,
    to: replay.source.to,
    pool: replay.source.pool,
    chainId: replay.source.chainId,
    reference: replay.source.reference,
    rule: replay.rule,
    calls,
    right,
    wrong: calls - right,
    tipRoomUsd: sum(sellers.map((s) => s.buyerCostTipRoomUsd)),
    jinjjaUsd: sum(sellers.map((s) => s.buyerCostJinjjaUsd)),
    refundedUsd: sum(sellers.map((s) => s.refundedUsd)),
    sellers,
  };
}
