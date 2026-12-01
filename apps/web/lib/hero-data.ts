import sample from "@/data/hero-sample.json";
import { getJson } from "./desk";
import type { FieldCall, FieldData, FieldPool, FieldSettlement, FieldSwap } from "./pool-field";
import type { DeskState, Signal, SignalDetail } from "./types";

/** The finalized sample (real mainnet pool reads; calls marked sample). Used whenever live data is missing. */
export const SAMPLE_FIELD = sample as unknown as FieldData;

export type FieldSource = "live" | "live-pools" | "sample";

interface SwapsResponse {
  at: number;
  pools: (Omit<FieldPool, "swaps"> & { swaps: (Omit<FieldSwap, "time"> & { time: string | number })[] })[];
}

/** The desk sends swap times as unix seconds; the field reads ISO strings. */
function normalize(pools: SwapsResponse["pools"]): FieldPool[] {
  return pools.map((p) => ({
    ...p,
    swaps: p.swaps
      .map((s) => ({ ...s, time: typeof s.time === "number" ? new Date(s.time < 1e12 ? s.time * 1000 : s.time).toISOString() : s.time }))
      .filter((s) => !Number.isNaN(Date.parse(s.time))),
  }));
}

const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

const iso = (unixSec: number) => new Date(unixSec * 1000).toISOString();

/** Minutes between the verdict and the HSP refund, from the call's own event log. */
async function refundMinutes(id: number): Promise<number | null> {
  try {
    const d = await getJson<SignalDetail>(`/api/signals/${id}`);
    const resolved = d.events.find((e) => e.kind === "resolved")?.at;
    const refunded = d.events.find((e) => e.kind === "refunded")?.at;
    if (!resolved || !refunded || refunded < resolved) return null;
    return Math.max(1, Math.ceil((refunded - resolved) / 60_000));
  } catch {
    return null;
  }
}

/** A judged call from the book, in the hero's call shape. `null` when it is not settled yet. */
async function toFieldCall(s: Signal, state: DeskState): Promise<FieldCall | null> {
  if (s.startTick === null || s.endTick === null || !s.direction || !s.sales.length) return null;
  const name = state.sellers.find((x) => x.key === s.seller)?.name ?? s.seller;
  const windowMin = s.refundDeadline ? Math.round((s.refundDeadline - s.resolveAt) / 60) : NaN;
  const refundWindowMin = windowMin >= 1 && windowMin <= 240 ? windowMin : 30;
  let settlement: FieldSettlement;
  if (s.outcome === "right") {
    settlement = { kind: "kept", sellerKeepsUsd: s.priceUsd, bondUnlocks: true };
  } else {
    const slashed = s.sales.find((x) => x.slashTx);
    const refunded = s.sales.find((x) => x.refund.recordTx || x.refund.hspTx);
    if (slashed) settlement = { kind: "slashed", refundWindowMin, paidToBuyerUsd: (slashed.amountUsd * 125) / 100 };
    else if (refunded) {
      const minutesAfterVerdict = await refundMinutes(s.id);
      if (minutesAfterVerdict === null) return null;
      settlement = { kind: "refunded", refundWindowMin, minutesAfterVerdict };
    } else return null; // refund still pending: not a finished story yet
  }
  return {
    id: `call-${s.id}`,
    sample: false,
    seller: name,
    market: s.market,
    thresholdBps: s.thresholdBps,
    horizonMin: Math.round((s.resolveAt - s.saleEnd) / 60),
    priceUsd: s.priceUsd,
    bondUsdt: (s.priceUsd * s.maxSales * 125) / 100,
    sealHash: s.commitHash,
    direction: s.direction === 1 ? "up" : "down",
    startTick: s.startTick,
    endTick: s.endTick,
    moveBps: s.endTick - s.startTick,
    startAt: iso(s.saleEnd),
    endAt: iso(s.resolveAt),
    outcome: s.outcome === "right" ? "right" : "wrong",
    settlement,
  };
}

/** Up to three recent real calls, mixing outcomes when the book has them (a right one first). */
async function realCalls(state: DeskState, pairs: Set<string>): Promise<FieldCall[]> {
  const judged = state.signals.filter((s) => (s.outcome === "right" || s.outcome === "wrong") && pairs.has(s.market));
  const mapped = (await Promise.all(judged.slice(0, 16).map((s) => toFieldCall(s, state)))).filter((c): c is FieldCall => c !== null);
  const pick: FieldCall[] = [];
  const take = (f: (c: FieldCall) => boolean) => {
    const c = mapped.find((x) => f(x) && !pick.includes(x));
    if (c) pick.push(c);
  };
  take((c) => c.outcome === "right");
  take((c) => c.settlement.kind === "slashed");
  take((c) => c.settlement.kind === "refunded");
  for (const c of mapped) if (pick.length < 3 && !pick.includes(c)) pick.push(c);
  return pick;
}

/**
 * Live pools from the desk (real HSK mainnet swaps and TVL) and real judged calls from the book.
 * Fewer than two finished real calls: the sample calls stay, labelled as samples. No desk: the sample, entirely.
 */
export async function loadFieldData(timeoutMs = 3500): Promise<{ data: FieldData; source: FieldSource }> {
  try {
    const [swaps, state] = await withTimeout(Promise.all([getJson<SwapsResponse>("/api/swaps"), getJson<DeskState>("/api/state").catch(() => null)]), timeoutMs);
    const pools = normalize(swaps.pools ?? []).filter((p) => p.tvlUsd > 0);
    if (!pools.length) return { data: SAMPLE_FIELD, source: "sample" };
    const pairs = new Set(pools.map((p) => p.pair));
    const real = state ? await withTimeout(realCalls(state, pairs), 1500).catch(() => []) : [];
    if (real.length >= 2) return { data: { pools, calls: real, heroSequence: real.map((c) => c.id) }, source: "live" };
    // Sample calls only on pools that are present live.
    const calls = SAMPLE_FIELD.calls.filter((c) => pairs.has(c.market));
    const seq = SAMPLE_FIELD.heroSequence.filter((id) => calls.some((c) => c.id === id));
    if (!calls.length) return { data: SAMPLE_FIELD, source: "sample" };
    return { data: { pools, calls, heroSequence: seq.length ? seq : [calls[0]!.id] }, source: "live-pools" };
  } catch {
    return { data: SAMPLE_FIELD, source: "sample" };
  }
}

export async function loadSwaps(): Promise<FieldPool[] | null> {
  try {
    return normalize((await getJson<SwapsResponse>("/api/swaps")).pools);
  } catch {
    return null;
  }
}
