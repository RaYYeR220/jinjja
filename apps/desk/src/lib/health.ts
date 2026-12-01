import { parseAbi, type Address, type PublicClient } from "viem";
import { MARKETS, aggregatorAbi } from "./markets.ts";

/** Chainlink CCIP on HSK Chain mainnet. */
const CCIP_ROUTER: Address = "0xf2Fd62c083F3BF324e99ce157D1a42d7EbA77f1d";
const CCIP_RMN_PROXY: Address = "0x59F168858472c5ECC217588678F6c378951Bd524";
/** CCIP chain selectors of the lanes an exit would use. */
const LANES = [
  { name: "Ethereum", selector: 5009297550715157269n },
  { name: "Arbitrum", selector: 4949039107694359620n },
  { name: "Base", selector: 15971525489660198786n },
] as const;
const ccipAbi = parseAbi(["function isCursed() view returns (bool)", "function isChainSupported(uint64) view returns (bool)"]);

export interface ChainHealth {
  at: number;
  ccip: { cursed: boolean | null; lanes: { name: string; supported: boolean | null }[]; note: string };
  feeds: { pair: string; price: number | null; ageSec: number | null; stale: boolean }[];
}

/**
 * Risk inputs the trader reads before holding inventory: can positions leave the chain (CCIP's Risk
 * Management Network curse state and lane support), and are the reference feeds fresh (APRO).
 */
export async function chainHealth(client: PublicClient): Promise<ChainHealth> {
  const read = async <T>(fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch {
      return null;
    }
  };
  const cursed = await read(() => client.readContract({ address: CCIP_RMN_PROXY, abi: ccipAbi, functionName: "isCursed" }));
  const lanes = await Promise.all(
    LANES.map(async (l) => ({ name: l.name, supported: await read(() => client.readContract({ address: CCIP_ROUTER, abi: ccipAbi, functionName: "isChainSupported", args: [l.selector] })) })),
  );
  const now = Math.floor(Date.now() / 1000);
  const feeds = await Promise.all(
    MARKETS.filter((m) => m.apro).map(async (m) => {
      const r = await read(() => client.readContract({ address: m.apro!, abi: aggregatorAbi, functionName: "latestRoundData" }));
      const ageSec = r ? now - Number(r[3]) : null;
      return { pair: `${m.symbol}/USD`, price: r ? Number(r[1]) / 1e8 : null, ageSec, stale: ageSec === null || ageSec > 25 * 3600 };
    }),
  );
  return {
    at: Date.now(),
    ccip: {
      cursed,
      lanes,
      note:
        cursed === true
          ? "CCIP's Risk Management Network has cursed HSK Chain: cross-chain sends revert, so positions can only exit through HSKSwap."
          : cursed === false
            ? "CCIP lanes are open."
            : "CCIP state could not be read.",
    },
    feeds,
  };
}
