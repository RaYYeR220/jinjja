import { parseAbi, type Address, type PublicClient } from "viem";

/** HSKSwap (Uniswap V3) markets on HSK Chain mainnet. Ids match the order they are added to the book. */
export interface Market {
  id: number;
  symbol: "HSK" | "ETH" | "BTC";
  pair: string;
  pool: Address;
  base: Address;
  baseDecimals: number;
  quote: Address;
  quoteDecimals: number;
  /** All three pools have the base asset as token0, so a higher tick means a higher price. */
  baseIsToken0: boolean;
  /** Reference market on Gate (public API) for spreads and momentum. */
  gatePair: string;
  /** APRO push feed (Chainlink AggregatorV3 interface) on HSK mainnet. */
  apro?: Address;
}

export const USDT: Address = "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029";

export const MARKETS: Market[] = [
  {
    id: 0,
    symbol: "HSK",
    pair: "WHSK/USDT",
    pool: "0x4ff515761864e7838b0adb8b5b2b8b7a068905dc",
    base: "0xB210D2120d57b758EE163cFfb43e73728c471Cf1",
    baseDecimals: 18,
    quote: USDT,
    quoteDecimals: 6,
    baseIsToken0: true,
    gatePair: "HSK_USDT",
    apro: "0x86CE42c1b714149Dc3A7b17169EF67b5F78A224b",
  },
  {
    id: 1,
    symbol: "ETH",
    pair: "WETH/USDT",
    pool: "0xb92b79ed6b370d5cfee2e14b1d0983c258304c16",
    base: "0xefd4bC9afD210517803f293ABABd701CaeeCdfd0",
    baseDecimals: 18,
    quote: USDT,
    quoteDecimals: 6,
    baseIsToken0: true,
    gatePair: "ETH_USDT",
    apro: "0xbB091f3b515059b7A887eDcC73dC2a2Fa65E0242",
  },
  {
    id: 2,
    symbol: "BTC",
    pair: "WBTC/USDT",
    pool: "0xd9ea2ce468957ba49ccc38c4758ed6ecd561449a",
    base: "0x6119CA49a79f5825C8B345F8d7aC36B272565b14",
    baseDecimals: 8,
    quote: USDT,
    quoteDecimals: 6,
    baseIsToken0: true,
    gatePair: "BTC_USDT",
    apro: "0x204ED500ab56A2E19B051561258E3A45c850360F",
  },
];

export const poolAbi = parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function observe(uint32[] secondsAgos) view returns (int56[] tickCumulatives, uint160[] secondsPerLiquidityCumulativeX128s)",
  "function liquidity() view returns (uint128)",
]);
export const aggregatorAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
]);

/** Human price (quote per base) for a tick. */
export function tickToPrice(m: Market, tick: number): number {
  const raw = Math.pow(1.0001, m.baseIsToken0 ? tick : -tick);
  return raw * Math.pow(10, m.baseDecimals - m.quoteDecimals);
}

/** Tick for a human price (inverse of tickToPrice). */
export function priceToTick(m: Market, price: number): number {
  const raw = price / Math.pow(10, m.baseDecimals - m.quoteDecimals);
  const t = Math.log(raw) / Math.log(1.0001);
  return m.baseIsToken0 ? t : -t;
}

/** Mean tick over a window ending `endAgo` seconds ago (Uniswap rounding toward −∞). */
export async function twapTick(client: PublicClient, m: Market, windowSec: number, endAgo = 0): Promise<number> {
  const [cum] = await client.readContract({ address: m.pool, abi: poolAbi, functionName: "observe", args: [[endAgo + windowSec, endAgo]] });
  const delta = BigInt(cum[1]!) - BigInt(cum[0]!);
  let t = delta / BigInt(windowSec);
  if (delta < 0n && delta % BigInt(windowSec) !== 0n) t -= 1n;
  return Number(t);
}

export interface Snapshot {
  market: Market;
  at: number;
  spotTick: number;
  twap5mTick: number;
  poolPrice: number;
  twapPrice: number;
  /** Gate last price, if reachable. */
  refPrice?: number;
  /** APRO feed price and its age in seconds, if fresh enough to read. */
  apro?: { price: number; ageSec: number };
  /** (pool twap − reference) / reference, in bps. Negative = the pool is cheap. */
  gapBps?: number;
  /** Gate 1-minute closes, oldest first (up to 120). */
  closes: number[];
  /** Pool 5-minute TWAP price one hour ago (lag reference). */
  twapPrice1hAgo?: number;
}

async function gateJson<T>(path: string): Promise<T | undefined> {
  try {
    const r = await fetch(`https://api.gateio.ws/api/v4${path}`, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return undefined;
    return (await r.json()) as T;
  } catch {
    return undefined;
  }
}

export async function snapshot(client: PublicClient, m: Market): Promise<Snapshot> {
  const [slot0, twap5mTick, twapHourAgo, ticker, candles, apro] = await Promise.all([
    client.readContract({ address: m.pool, abi: poolAbi, functionName: "slot0" }),
    twapTick(client, m, 300),
    twapTick(client, m, 300, 3600).catch(() => undefined),
    gateJson<{ last: string }[]>(`/spot/tickers?currency_pair=${m.gatePair}`),
    gateJson<string[][]>(`/spot/candlesticks?currency_pair=${m.gatePair}&interval=1m&limit=120`),
    m.apro
      ? client.readContract({ address: m.apro, abi: aggregatorAbi, functionName: "latestRoundData" }).catch(() => undefined)
      : Promise.resolve(undefined),
  ]);
  const spotTick = Number(slot0[1]);
  const twapPrice = tickToPrice(m, twap5mTick);
  const refPrice = ticker?.[0]?.last ? Number(ticker[0].last) : undefined;
  const closes = (candles ?? []).map((c) => Number(c[2])).filter((x) => Number.isFinite(x) && x > 0);
  const now = Math.floor(Date.now() / 1000);
  return {
    market: m,
    at: Date.now(),
    spotTick,
    twap5mTick,
    poolPrice: tickToPrice(m, spotTick),
    twapPrice,
    refPrice,
    apro: apro ? { price: Number(apro[1]) / 1e8, ageSec: now - Number(apro[3]) } : undefined,
    gapBps: refPrice ? Math.round(((twapPrice - refPrice) / refPrice) * 10_000) : undefined,
    closes,
    twapPrice1hAgo: twapHourAgo === undefined ? undefined : tickToPrice(m, twapHourAgo),
  };
}
