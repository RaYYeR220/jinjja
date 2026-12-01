/**
 * Replays the four seller strategies over real history and judges every call exactly the way the
 * book does: start = pool 5-minute TWAP at sale end, end = pool 5-minute TWAP at the horizon, right
 * iff direction × (end − start) ≥ threshold ticks. Inputs are the HSKSwap WHSK/USDT pool's own
 * observations (HSK mainnet) and Gate 1-minute candles. Output: results/replay.json.
 *
 *   npx tsx scripts/replay.ts [rpcUrl]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createPublicClient, http } from "viem";
import { MARKETS, poolAbi, tickToPrice, type Snapshot } from "../src/lib/markets.ts";
import { STRATEGIES } from "../src/lib/strategies.ts";

const rpc = process.argv[2] ?? "https://mainnet02.hashkeychain.net";
const client = createPublicClient({ transport: http(rpc, { retryCount: 3 }) });
const m = MARKETS[0]!;
const STEP = 300; // seconds between TWAP samples
const W = 300; // TWAP window, as in the book

async function poolTwaps(): Promise<{ now: number; twap: Map<number, number> }> {
  // Oldest reachable observation (binary search on observe()).
  let lo = 0;
  let hi = 7 * 86_400;
  while (hi - lo > 600) {
    const mid = Math.floor((lo + hi) / 2);
    try {
      await client.readContract({ address: m.pool, abi: poolAbi, functionName: "observe", args: [[mid]] });
      lo = mid;
    } catch {
      hi = mid;
    }
  }
  const block = await client.getBlock();
  const now = Number(block.timestamp);
  const agos: number[] = [];
  for (let a = 0; a + W <= lo; a += STEP) agos.push(a);
  const pts = [...new Set(agos.flatMap((a) => [a, a + W]))].sort((x, y) => x - y);
  const cum = new Map<number, bigint>();
  for (let i = 0; i < pts.length; i += 150) {
    const chunk = pts.slice(i, i + 150);
    const [c] = await client.readContract({ address: m.pool, abi: poolAbi, functionName: "observe", args: [chunk] });
    chunk.forEach((p, j) => cum.set(p, BigInt(c[j]!)));
  }
  const twap = new Map<number, number>(); // unix time (end of window) -> mean tick
  for (const a of agos) {
    const d = cum.get(a)! - cum.get(a + W)!;
    let t = d / BigInt(W);
    if (d < 0n && d % BigInt(W) !== 0n) t -= 1n;
    twap.set(now - a, Number(t));
  }
  return { now, twap };
}

async function gateCloses(from: number, to: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  for (let start = from; start < to; start += 900 * 60) {
    const end = Math.min(to, start + 900 * 60);
    const r = await fetch(`https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${m.gatePair}&interval=1m&from=${start}&to=${end}`);
    const rows = (await r.json()) as string[][];
    for (const c of rows) out.set(Number(c[0]), Number(c[2]));
  }
  return out;
}

/** TWAP tick of the 5-minute window ending at (or just before) unix time t. */
function twapAt(twap: Map<number, number>, t: number): number | undefined {
  let best: number | undefined;
  let bestT = -Infinity;
  for (const [k, v] of twap) if (k <= t && k > bestT && t - k < STEP) {
    bestT = k;
    best = v;
  }
  return best;
}

async function main() {
  const { now, twap } = await poolTwaps();
  const times = [...twap.keys()].sort((a, b) => a - b);
  const first = times[0]!;
  const closes = await gateCloses(first - 3 * 3600, now);
  const closeTimes = [...closes.keys()].sort((a, b) => a - b);

  type Call = { seller: string; at: number; direction: number; threshold: number; horizon: number; price: number; start: number; end: number; move: number; right: boolean };
  const calls: Call[] = [];
  const openUntil = new Map<string, number>();
  for (let t = first + 3600; t < now; t += 900) {
    const tickNow = twapAt(twap, t);
    const tickHour = twapAt(twap, t - 3600);
    if (tickNow === undefined) continue;
    const cs = closeTimes.filter((x) => x <= t).slice(-120).map((x) => closes.get(x)!);
    const snap: Snapshot = {
      market: m,
      at: t * 1000,
      spotTick: tickNow,
      twap5mTick: tickNow,
      poolPrice: tickToPrice(m, tickNow),
      twapPrice: tickToPrice(m, tickNow),
      closes: cs,
      twapPrice1hAgo: tickHour === undefined ? undefined : tickToPrice(m, tickHour),
    };
    for (const st of STRATEGIES) {
      if ((openUntil.get(st.key) ?? 0) > t) continue;
      const c = st.propose(snap);
      if (!c) continue;
      const saleEnd = t + c.saleWindowSec;
      const resolveAt = saleEnd + c.horizonSec;
      if (resolveAt > now) continue;
      const start = twapAt(twap, saleEnd);
      const end = twapAt(twap, resolveAt);
      if (start === undefined || end === undefined) continue;
      const move = end - start;
      calls.push({ seller: st.key, at: t, direction: c.direction, threshold: c.thresholdBps, horizon: c.horizonSec, price: c.priceUsd, start, end, move, right: c.direction * move >= c.thresholdBps });
      openUntil.set(st.key, resolveAt);
    }
  }

  const sellers = STRATEGIES.map((st) => {
    const xs = calls.filter((c) => c.seller === st.key);
    const right = xs.filter((c) => c.right).length;
    // Coin-flip baseline on the very same windows and thresholds.
    const coin = xs.reduce((s, c) => s + ((c.move >= c.threshold ? 0.5 : 0) + (-c.move >= c.threshold ? 0.5 : 0)), 0);
    const spentTipRoom = xs.reduce((s, c) => s + c.price, 0);
    const spentJinjja = xs.filter((c) => c.right).reduce((s, c) => s + c.price, 0);
    return {
      seller: st.key,
      calls: xs.length,
      right,
      hitRate: xs.length ? right / xs.length : null,
      coinFlipHitRate: xs.length ? coin / xs.length : null,
      buyerCostTipRoomUsd: +spentTipRoom.toFixed(2),
      buyerCostJinjjaUsd: +spentJinjja.toFixed(2),
      refundedUsd: +(spentTipRoom - spentJinjja).toFixed(2),
    };
  });
  const out = {
    generatedAt: new Date().toISOString(),
    source: { pool: m.pool, chainId: 177, rpc, reference: `Gate ${m.gatePair} 1m`, from: new Date(first * 1000).toISOString(), to: new Date(now * 1000).toISOString(), hours: +((now - first) / 3600).toFixed(1) },
    rule: "right iff direction × (TWAP5m at horizon − TWAP5m at sale end) ≥ threshold ticks; one open call per seller",
    sellers,
    calls,
  };
  mkdirSync("results", { recursive: true });
  writeFileSync("results/replay.json", JSON.stringify(out, null, 2));
  console.table(sellers);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
