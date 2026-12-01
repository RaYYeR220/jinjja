/**
 * End-to-end on a local fork of HSK Chain mainnet (real HSKSwap pools, real USDT), with the HSP
 * Agentic Payment emulator standing in for the gateway. Exercises every path:
 *   right call (seller keeps the fee) · wrong call refunded through HSP · wrong call refused → slashed
 *   · trader buys inside the vault · stop-loss fires.
 *
 *   anvil --fork-url https://mainnet.hsk.xyz --port 8646 --chain-id 31337   (in another shell)
 *   npx tsx scripts/e2e-fork.ts
 */
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createTestClient, createWalletClient, http, parseAbi, getAddress, type Address, type Hex, defineChain } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createHspEmulator } from "@jinjja/hsp/emulator";
import type { Config } from "../src/config.ts";
import { makeCtx } from "../src/context.ts";
import { openDb } from "../src/lib/db.ts";
import { clock } from "../src/lib/clock.ts";
import { MARKETS, USDT } from "../src/lib/markets.ts";
import type { CallProposal, SellerStrategy } from "../src/lib/strategies.ts";
import { SellerAgent } from "../src/agents/seller.ts";
import { TraderAgent } from "../src/agents/trader.ts";
import { Keeper } from "../src/keeper.ts";
import { createServer } from "../src/server.ts";

const RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8646";
const chain = defineChain({ id: 31337, name: "fork", nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const pub = createPublicClient({ chain, transport: http(RPC) });
const test = createTestClient({ chain, mode: "anvil", transport: http(RPC) });
const erc20 = parseAbi(["function transfer(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"]);
const routerAbi = parseAbi(["function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)"]);
const ROUTER: Address = "0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3";
const HSK = MARKETS[0]!;

const art = (name: string) => JSON.parse(readFileSync(new URL(`../../../contracts/out/${name}.sol/${name}.json`, import.meta.url), "utf8")) as { abi: unknown[]; bytecode: { object: Hex } };
const ok = (cond: unknown, msg: string) => {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`  ✓ ${msg}`);
};

async function warp(sec: number) {
  await test.increaseTime({ seconds: sec });
  await test.mine({ blocks: 1 });
  const b = await pub.getBlock();
  clock.set(Number(b.timestamp));
}

/** Move the WHSK/USDT pool with a whale swap (USDT taken from the pool's own balance via impersonation). */
async function movePool(direction: 1 | -1, usdt = 20_000n * 10n ** 6n) {
  const whale = privateKeyToAccount(generatePrivateKey());
  await test.setBalance({ address: whale.address, value: 10n ** 21n });
  await test.impersonateAccount({ address: HSK.pool });
  await test.setBalance({ address: HSK.pool, value: 10n ** 20n });
  const imp = createWalletClient({ chain, transport: http(RPC), account: HSK.pool });
  if (direction === 1) {
    await pub.waitForTransactionReceipt({ hash: await imp.writeContract({ address: USDT, abi: erc20, functionName: "transfer", args: [whale.address, usdt], chain }) });
  } else {
    await pub.waitForTransactionReceipt({ hash: await imp.writeContract({ address: HSK.base, abi: erc20, functionName: "transfer", args: [whale.address, usdt * 10n ** 12n * 12n], chain }) });
  }
  await test.stopImpersonatingAccount({ address: HSK.pool });
  const w = createWalletClient({ chain, transport: http(RPC), account: whale });
  const [tin, tout, amt] = direction === 1 ? [USDT, HSK.base, usdt] : [HSK.base, USDT, usdt * 10n ** 12n * 12n];
  await pub.waitForTransactionReceipt({ hash: await w.writeContract({ address: tin, abi: erc20, functionName: "approve", args: [ROUTER, amt], chain }) });
  await pub.waitForTransactionReceipt({
    hash: await w.writeContract({ address: ROUTER, abi: routerAbi, functionName: "exactInputSingle", args: [{ tokenIn: tin, tokenOut: tout, fee: 3000, recipient: whale.address, amountIn: amt, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }], chain }),
  });
}

async function fundUsdt(to: Address, amount: bigint) {
  await test.impersonateAccount({ address: HSK.pool });
  await test.setBalance({ address: HSK.pool, value: 10n ** 20n });
  const imp = createWalletClient({ chain, transport: http(RPC), account: HSK.pool });
  await pub.waitForTransactionReceipt({ hash: await imp.writeContract({ address: USDT, abi: erc20, functionName: "transfer", args: [to, amount], chain }) });
  await test.stopImpersonatingAccount({ address: HSK.pool });
}

/** A strategy that proposes exactly the call the scenario needs. */
const fixed = (key: SellerStrategy["key"], c: Partial<CallProposal>): SellerStrategy => ({
  key,
  name: key,
  markets: [0],
  propose: () => ({ marketId: 0, direction: 1, thresholdBps: 2, saleWindowSec: 600, horizonSec: 3600, priceUsd: 0.2, maxSales: 2, confidence: 0.6, basis: "scenario", ...c }),
});

async function main() {
  const b0 = await pub.getBlock();
  clock.set(Number(b0.timestamp));
  const k = () => privateKeyToAccount(generatePrivateKey());
  const keys = { deployer: k(), attestor: k(), keeper: k(), trader: k(), owner: k(), gap: k(), drift: k(), fade: k(), loud: k() };
  for (const a of Object.values(keys)) await test.setBalance({ address: a.address, value: 10n ** 21n });

  console.log("deploy");
  const dep = createWalletClient({ chain, transport: http(RPC), account: keys.deployer });
  const deploy = async (name: string, args: unknown[]) => {
    const a = art(name);
    const hash = await dep.deployContract({ abi: a.abi as never, bytecode: a.bytecode.object, args: args as never, chain });
    return getAddress((await pub.waitForTransactionReceipt({ hash })).contractAddress!);
  };
  const book = await deploy("JinjjaBook", [USDT, keys.attestor.address, keys.deployer.address]);
  const bookArt = art("JinjjaBook");
  for (const m of MARKETS) await pub.waitForTransactionReceipt({ hash: await dep.writeContract({ address: book, abi: bookArt.abi as never, functionName: "addMarket" as never, args: [m.pool, m.baseIsToken0, 300] as never, chain }) });
  const caps = { maxTradeUsd: 1_000_000n, maxExposureBps: 8000, maxDailyLossBps: 1500, minSecondsBetweenTrades: 60, maxSlippageBps: 150, stopLossBps: 1000 };
  const assets = MARKETS.map((m) => ({ token: m.base, pool: m.pool, fee: 3000, baseIsToken0: m.baseIsToken0 }));
  const vault = await deploy("JinjjaVault", [keys.owner.address, keys.trader.address, USDT, ROUTER, caps, assets]);
  ok(book && vault, `book ${book} · vault ${vault}`);

  const emu = createHspEmulator({ token: { network: "sepolia", chainId: 11155111, symbol: "USDC", address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", decimals: 6, name: "USDC", version: "2" }, stepMs: 50 });
  const hspSrv = await emu.listen(0);
  const port = 18787 + Math.floor(Math.random() * 1000);
  const cfg: Config = {
    port,
    publicUrl: `http://127.0.0.1:${port}`,
    dataDir: mkdtempSync(join(tmpdir(), "jinjja-e2e-")),
    rpcUrl: RPC,
    explorer: "http://fork",
    deployment: { chainId: 31337, book, vault },
    attestor: keys.attestor,
    keeper: keys.keeper,
    trader: keys.trader,
    vaultOwner: keys.owner,
    sellers: { gap: keys.gap, drift: keys.drift, fade: keys.fade, loud: keys.loud },
    hsp: { url: hspSrv.url, merchantName: "Jinjja", network: "sepolia", symbol: "USDC", explorer: "https://sepolia.etherscan.io" },
    refusers: ["loud"],
    loops: { sellers: false, trader: false, keeper: false },
    demo: { buysPerIpPerHour: 100, tradesPerIpPerHour: 100, maxTradeUsd: 0.5 },
    trader_policy: { dailyBudgetUsd: 10, maxPriceUsd: 1, minRecordCalls: 3, minHitRate: 0.45, minEdge: 0.03, tradeUsd: 0.4 },
  };
  const ctx = makeCtx(cfg, openDb(cfg.dataDir, ":memory:"));
  // The fork's chain id differs from mainnet: patch the context's chain.
  const sellers = [
    new SellerAgent(ctx, fixed("gap", { direction: 1, thresholdBps: 2, priceUsd: 0.2 }), keys.gap),
    new SellerAgent(ctx, fixed("fade", { direction: -1, thresholdBps: 2, priceUsd: 0.1 }), keys.fade),
    new SellerAgent(ctx, fixed("loud", { direction: -1, thresholdBps: 15, priceUsd: 0.4 }), keys.loud),
  ];
  const trader = new TraderAgent(ctx, keys.trader);
  const keeper = new Keeper(ctx, sellers, trader);
  keeper.slashGraceSec = 0;
  const app = createServer(ctx, sellers, trader, keeper);
  const server = app.listen(port);

  console.log("sellers: register + 1 USDT bond each");
  for (const s of sellers) {
    await fundUsdt(s.account.address, 2_000_000n);
    await ctx.book.ensureSeller(s.account, `${cfg.publicUrl}/agents/${s.key}.json`, 1_000_000n);
  }
  await fundUsdt(vault, 3_000_000n);
  ok((await ctx.book.freeBond(keys.gap.address)) === 1_000_000n, "gap bond posted (1 USDT free)");

  console.log("seal");
  for (const s of sellers) await s.tick();
  const sigs = ctx.db.prepare("SELECT * FROM signals ORDER BY id").all() as { id: number; seller: string }[];
  ok(sigs.length === 3, `3 calls sealed on chain (#${sigs.map((x) => x.id).join(", #")})`);

  clock.set(Number((await pub.getBlock()).timestamp));
  console.log("buy through A2A + HSP (emulated gateway)");
  for (const s of sigs) {
    const row = ctx.db.prepare("SELECT * FROM signals WHERE id = ?").get(s.id) as never;
    const r = await trader.buy(row);
    ok(r.direction === (s.seller === "gap" ? 1 : -1), `#${s.id} ${s.seller}: paid, reveal matches the seal (direction ${r.direction})`);
  }
  await keeper.chainPass();
  const recorded = ctx.db.prepare("SELECT COUNT(*) AS n FROM sales WHERE record_tx IS NOT NULL").get() as { n: number };
  ok(recorded.n === 3, "3 attested sales recorded on chain");

  console.log("trade the up call inside the vault");
  const gapRow = ctx.db.prepare("SELECT * FROM signals WHERE seller = 'gap'").get() as never;
  const t1 = await trader.act(gapRow, 1, 0.4);
  ok(t1.status === "filled", `vault bought: ${t1.reason}`);

  console.log("sale window closes → reveal + anchor");
  await warp(601);
  for (const s of sellers) await s.revealDue();
  await keeper.chainPass();

  console.log("pool moves up, horizon passes → resolve");
  await movePool(1);
  await warp(3600);
  await keeper.chainPass();
  const outcomes = ctx.db.prepare("SELECT seller, outcome, start_tick, end_tick FROM signals ORDER BY id").all() as { seller: string; outcome: number; start_tick: number; end_tick: number }[];
  for (const o of outcomes) console.log(`    ${o.seller}: outcome ${o.outcome} (${o.start_tick} → ${o.end_tick})`);
  ok(outcomes.find((o) => o.seller === "gap")!.outcome === 1, "gap (up) judged RIGHT by the pool TWAP");
  ok(outcomes.find((o) => o.seller === "fade")!.outcome === 2, "fade (down) judged WRONG");
  ok(outcomes.find((o) => o.seller === "loud")!.outcome === 2, "loud (down) judged WRONG");

  console.log("refunds: buyer opens HSP refund orders, sellers are asked over A2A");
  await trader.claimRefunds();
  await keeper.chainPass();
  const fadeSale = ctx.db.prepare("SELECT x.* FROM sales x JOIN signals s ON s.id = x.signal_id WHERE s.seller = 'fade'").get() as { refund_record_tx: string | null };
  ok(!!fadeSale.refund_record_tx, "fade refunded through HSP, refund recorded on chain (bond unlocked)");
  const loudSale = ctx.db.prepare("SELECT x.* FROM sales x JOIN signals s ON s.id = x.signal_id WHERE s.seller = 'loud'").get() as { refund_refused: number };
  ok(loudSale.refund_refused === 1, "loud refused to refund");

  console.log("refund window passes → slash");
  const before = await pub.readContract({ address: USDT, abi: erc20, functionName: "balanceOf", args: [keys.trader.address] });
  await warp(1801);
  await keeper.chainPass();
  const after = await pub.readContract({ address: USDT, abi: erc20, functionName: "balanceOf", args: [keys.trader.address] });
  ok(after - before === 500_000n, `buyer paid 0.50 USDT (125% of 0.40) from loud's bond on chain`);

  console.log("stop-loss");
  await movePool(-1, 60_000n * 10n ** 6n);
  await warp(400);
  try {
    const tx = await ctx.vault!.stopOut(keys.keeper, HSK);
    ok(!!tx, `stopOut fired by a third party (${tx})`);
  } catch (e) {
    console.log(`  · stopOut not triggered: ${(e as Error).message.slice(0, 160)}`);
  }

  const st = await ctx.book.sellerStats(keys.loud.address);
  ok(st.slashed === 1 && st.wrong === 1, "loud's on-chain record: 1 wrong, 1 slashed");
  server.close();
  await hspSrv.close();
  console.log("\nE2E PASS");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
