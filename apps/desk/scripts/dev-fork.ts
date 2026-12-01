/**
 * Local development desk: the full product on a fork of HSK Chain mainnet, with the HSP Agentic
 * Payment emulator standing in for the gateway and fast demo timings (5-minute sale windows,
 * 10-minute horizons). A background swapper nudges the WHSK/USDT pool so calls land both ways.
 *
 *   anvil --fork-url https://mainnet02.hashkeychain.net --port 8646 --chain-id 31337
 *   npx tsx scripts/dev-fork.ts            # desk on http://localhost:8787
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { createPublicClient, createTestClient, createWalletClient, defineChain, getAddress, http, parseAbi, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createHspEmulator } from "@jinjja/hsp/emulator";
import type { Config } from "../src/config.ts";
import { makeCtx } from "../src/context.ts";
import { openDb } from "../src/lib/db.ts";
import { MARKETS, USDT } from "../src/lib/markets.ts";
import { clock } from "../src/lib/clock.ts";
import { STRATEGIES, type SellerStrategy } from "../src/lib/strategies.ts";
import { SellerAgent } from "../src/agents/seller.ts";
import { TraderAgent } from "../src/agents/trader.ts";
import { Keeper } from "../src/keeper.ts";
import { createServer } from "../src/server.ts";
import { mountMcp } from "../src/mcp.ts";

const RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8646";
const PORT = Number(process.env.PORT ?? 8787);
const chain = defineChain({ id: 31337, name: "fork", nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const pub = createPublicClient({ chain, transport: http(RPC) });
const test = createTestClient({ chain, mode: "anvil", transport: http(RPC) });
const erc20 = parseAbi(["function transfer(address,uint256) returns (bool)", "function approve(address,uint256) returns (bool)"]);
const routerAbi = parseAbi(["function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)"]);
const ROUTER: Address = "0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3";
const HSK = MARKETS[0]!;
const art = (name: string) => JSON.parse(readFileSync(new URL(`../../../contracts/out/${name}.sol/${name}.json`, import.meta.url), "utf8")) as { abi: unknown[]; bytecode: { object: Hex } };

async function fromPool(token: Address, to: Address, amount: bigint) {
  await test.impersonateAccount({ address: HSK.pool });
  await test.setBalance({ address: HSK.pool, value: 10n ** 20n });
  const imp = createWalletClient({ chain, transport: http(RPC), account: HSK.pool });
  await pub.waitForTransactionReceipt({ hash: await imp.writeContract({ address: token, abi: erc20, functionName: "transfer", args: [to, amount], chain }) });
  await test.stopImpersonatingAccount({ address: HSK.pool });
}

/** Demo timings: every seller always has a view, so the book never sits empty. */
const demo = (s: SellerStrategy): SellerStrategy => ({
  ...s,
  propose: (snap) => {
    const real = s.propose(snap);
    const base = real ?? { marketId: 0, direction: (Math.random() < 0.5 ? 1 : -1) as 1 | -1, thresholdBps: s.key === "loud" ? 15 : 3, priceUsd: s.key === "loud" ? 0.4 : 0.15, maxSales: 2, confidence: s.key === "loud" ? 0.95 : 0.5, basis: "demo: no live signal, sealed a view anyway", saleWindowSec: 300, horizonSec: 600 };
    return { ...base, saleWindowSec: 300, horizonSec: 600, maxSales: Math.min(base.maxSales, 3) };
  },
});

async function main() {
  const k = () => privateKeyToAccount(generatePrivateKey());
  const keys = { deployer: k(), attestor: k(), keeper: k(), trader: k(), owner: k(), gap: k(), drift: k(), fade: k(), loud: k(), mover: k() };
  for (const a of Object.values(keys)) await test.setBalance({ address: a.address, value: 10n ** 21n });
  const dep = createWalletClient({ chain, transport: http(RPC), account: keys.deployer });
  const deploy = async (name: string, args: unknown[]) => {
    const a = art(name);
    const hash = await dep.deployContract({ abi: a.abi as never, bytecode: a.bytecode.object, args: args as never, chain });
    return getAddress((await pub.waitForTransactionReceipt({ hash })).contractAddress!);
  };
  const book = await deploy("JinjjaBook", [USDT, keys.attestor.address, keys.deployer.address]);
  for (const m of MARKETS) await pub.waitForTransactionReceipt({ hash: await dep.writeContract({ address: book, abi: art("JinjjaBook").abi as never, functionName: "addMarket" as never, args: [m.pool, m.baseIsToken0, 300] as never, chain }) });
  const caps = { maxTradeUsd: 1_000_000n, maxExposureBps: 6000, maxDailyLossBps: 1000, minSecondsBetweenTrades: 60, maxSlippageBps: 100, stopLossBps: 500 };
  const vault = await deploy("JinjjaVault", [keys.owner.address, keys.trader.address, USDT, ROUTER, caps, MARKETS.map((m) => ({ token: m.base, pool: m.pool, fee: 3000, baseIsToken0: m.baseIsToken0 }))]);
  await fromPool(USDT, vault, 3_000_000n);

  const emu = createHspEmulator({ token: { network: "sepolia", chainId: 11155111, symbol: "USDC", address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", decimals: 6, name: "USDC", version: "2" }, stepMs: 1500 });
  const hspSrv = await emu.listen(0);
  process.env.SELLER_TICK_MS ??= "30000";
  process.env.TRADER_TICK_MS ??= "20000";
  process.env.SLASH_GRACE_SEC ??= "60";
  const cfg: Config = {
    port: PORT,
    publicUrl: `http://localhost:${PORT}`,
    dataDir: mkdtempSync(join(tmpdir(), "jinjja-dev-")),
    rpcUrl: RPC,
    explorer: "https://hsk.blockscout.com",
    deployment: { chainId: 31337, book, vault },
    attestor: keys.attestor,
    keeper: keys.keeper,
    trader: keys.trader,
    vaultOwner: keys.owner,
    sellers: { gap: keys.gap, drift: keys.drift, fade: keys.fade, loud: keys.loud },
    hsp: { url: hspSrv.url, merchantName: "Jinjja", network: "sepolia", symbol: "USDC", explorer: "https://sepolia.etherscan.io" },
    refusers: ["loud"],
    loops: { sellers: true, trader: true, keeper: true },
    demo: { buysPerIpPerHour: 30, tradesPerIpPerHour: 30, maxTradeUsd: 0.5 },
    trader_policy: { dailyBudgetUsd: 20, maxPriceUsd: 0.5, minRecordCalls: 3, minHitRate: 0.45, minEdge: -1, tradeUsd: 0.3 },
  };
  // Keep the desk clock on chain time (a reused fork may have been warped by tests).
  await test.mine({ blocks: 1 });
  clock.set(Number((await pub.getBlock()).timestamp));
  const ctx = makeCtx(cfg, openDb(cfg.dataDir));
  const sellers = STRATEGIES.map((s) => new SellerAgent(ctx, demo(s), cfg.sellers[s.key]));
  for (const s of sellers) {
    await fromPool(USDT, s.account.address, 5_000_000n);
    await ctx.book.ensureSeller(s.account, `${cfg.publicUrl}/agents/${s.key}.json`, 4_000_000n);
  }
  const trader = new TraderAgent(ctx, keys.trader);
  const keeper = new Keeper(ctx, sellers, trader);
  const app = createServer(ctx, sellers, trader, keeper);
  mountMcp(app, ctx, sellers, trader, keeper);
  app.listen(PORT, () => {
    console.log(`[dev-fork] desk on http://localhost:${PORT} · book ${book} · vault ${vault} · HSP emulator ${hspSrv.url}`);
    keeper.start();
  });

  // Nudge the pool every 90 s so calls resolve both ways.
  await fromPool(USDT, keys.mover.address, 200_000n * 10n ** 6n);
  await fromPool(HSK.base, keys.mover.address, 2_000_000n * 10n ** 18n);
  const mover = createWalletClient({ chain, transport: http(RPC), account: keys.mover });
  for (const t of [USDT, HSK.base]) await pub.waitForTransactionReceipt({ hash: await mover.writeContract({ address: t, abi: erc20, functionName: "approve", args: [ROUTER, 2n ** 255n], chain }) });
  setInterval(async () => {
    try {
      const up = Math.random() < 0.5;
      const amt = up ? BigInt(Math.floor(500 + Math.random() * 3000)) * 10n ** 6n : BigInt(Math.floor(6_000 + Math.random() * 36_000)) * 10n ** 18n;
      await mover.writeContract({ address: ROUTER, abi: routerAbi, functionName: "exactInputSingle", args: [{ tokenIn: up ? USDT : HSK.base, tokenOut: up ? HSK.base : USDT, fee: 3000, recipient: keys.mover.address, amountIn: amt, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }], chain });
    } catch (e) {
      console.warn("[mover]", (e as Error).message.slice(0, 120));
    }
  }, 90_000);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
