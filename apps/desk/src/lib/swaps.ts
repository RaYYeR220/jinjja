import { parseAbi, type PublicClient } from "viem";
import { MARKETS, tickToPrice } from "./markets.ts";

const balanceAbi = parseAbi(["function balanceOf(address) view returns (uint256)"]);

export interface PoolSwaps {
  pair: string;
  pool: string;
  tvlUsd?: number;
  priceUsdt: number;
  swaps: { usdt: number; side: "buy" | "sell"; tick: number; time: number; iso: string; tx: string }[];
}

interface BlockscoutLog {
  block_number: number;
  transaction_hash: string;
  decoded?: { method_call?: string; parameters?: { name: string; value: string }[] };
}

/**
 * Recent real swaps on the three HSKSwap pools the book judges, oldest first (for the landing's
 * pool field). Always HSK Chain mainnet, read from Blockscout's decoded logs (no block-range limits);
 * USDT is token1 in all three pools, so amount1 > 0 means USDT went in: a buy of the asset.
 */
export async function recentSwaps(explorer = "https://hsk.blockscout.com", client?: PublicClient): Promise<PoolSwaps[]> {
  const out: PoolSwaps[] = [];
  for (const m of MARKETS) {
    let swaps: PoolSwaps["swaps"] = [];
    try {
      const r = await fetch(`${explorer}/api/v2/addresses/${m.pool}/logs`, { signal: AbortSignal.timeout(10_000) });
      const j = (await r.json()) as { items?: BlockscoutLog[] };
      const items = (j.items ?? []).filter((l) => l.decoded?.method_call?.startsWith("Swap("));
      // Block times: one lookup for the newest block, then HSK Chain's 2-second block cadence.
      const newest = items[0]?.block_number;
      let newestTime = Math.floor(Date.now() / 1000);
      if (newest) {
        const b = await fetch(`${explorer}/api/v2/blocks/${newest}`, { signal: AbortSignal.timeout(10_000) }).then((x) => x.json() as Promise<{ timestamp?: string }>).catch(() => ({}) as { timestamp?: string });
        if (b.timestamp) newestTime = Math.floor(Date.parse(b.timestamp) / 1000);
      }
      swaps = items
        .map((l) => {
          const p = Object.fromEntries((l.decoded?.parameters ?? []).map((x) => [x.name, x.value]));
          const amount1 = BigInt(p.amount1 ?? "0");
          const time = newestTime - (newest! - l.block_number) * 2;
          return {
            usdt: Math.abs(Number(amount1)) / 1e6,
            side: (amount1 > 0n ? "buy" : "sell") as "buy" | "sell",
            tick: Number(p.tick ?? 0),
            time,
            iso: new Date(time * 1000).toISOString(),
            tx: l.transaction_hash,
          };
        })
        .reverse();
    } catch {
      swaps = [];
    }
    const last = swaps[swaps.length - 1];
    const priceUsdt = last ? tickToPrice(m, last.tick) : 0;
    let tvlUsd: number | undefined;
    if (client) {
      try {
        const [q, b] = await Promise.all([
          client.readContract({ address: m.quote, abi: balanceAbi, functionName: "balanceOf", args: [m.pool] }),
          client.readContract({ address: m.base, abi: balanceAbi, functionName: "balanceOf", args: [m.pool] }),
        ]);
        tvlUsd = Math.round(Number(q) / 10 ** m.quoteDecimals + (Number(b) / 10 ** m.baseDecimals) * priceUsdt);
      } catch {
        tvlUsd = undefined;
      }
    }
    out.push({ pair: m.pair, pool: m.pool, tvlUsd, priceUsdt, swaps });
  }
  return out;
}
