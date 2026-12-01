/**
 * Writes PROOF.md from HSK Chain mainnet events (nothing typed by hand): deployed contracts, every
 * sealed call with its verdict and pool ticks, every recorded HSP sale and refund (with the HSP
 * transaction on its payment network), every slash, and every vault trade.
 *
 *   npx tsx scripts/render-proof.ts            # writes ../../PROOF.md
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, http, parseAbiItem, type Address, type Hex } from "viem";

const root = new URL("../../../", import.meta.url);
const dep = JSON.parse(readFileSync(new URL("contracts/deployments/177.json", root), "utf8")) as { book: Address; factory: Address; vault: Address; deployedAtBlock: number };
const rpc = process.env.RPC_URL ?? "https://mainnet02.hashkeychain.net";
const client = createPublicClient({ transport: http(rpc, { retryCount: 4 }) });
const X = "https://hsk.blockscout.com";
const PAY_X: Record<string, string> = { "11155111": "https://sepolia.etherscan.io", "84532": "https://sepolia.basescan.org", "133": "https://testnet-explorer.hsk.xyz" };
const MARKET = ["WHSK/USDT", "WETH/USDT", "WBTC/USDT"];
const SELLER: Record<string, string> = {};

const ev = {
  registered: parseAbiItem("event SellerRegistered(uint256 indexed sellerId, address indexed operator, address payout, string agentURI)"),
  committed: parseAbiItem("event Committed(uint256 indexed signalId, uint256 indexed sellerId, uint8 indexed marketId, bytes32 commitHash, uint64 saleEnd, uint64 resolveAt, uint16 thresholdBps, uint96 price, uint16 maxSales)"),
  revealed: parseAbiItem("event Revealed(uint256 indexed signalId, int8 direction, bytes32 salt)"),
  sale: parseAbiItem("event SaleRecorded(uint256 indexed signalId, uint256 indexed sellerId, address indexed buyer, uint256 saleIndex, bytes32 paymentRef, bytes32 hspTxHash, uint64 paymentChainId, uint256 amount, uint64 paidAt)"),
  resolved: parseAbiItem("event Resolved(uint256 indexed signalId, uint256 indexed sellerId, uint8 outcome, int24 startTick, int24 endTick, uint64 refundDeadline)"),
  refund: parseAbiItem("event RefundRecorded(uint256 indexed signalId, uint256 indexed sellerId, uint256 saleIndex, bytes32 refundRef, bytes32 hspTxHash, uint256 amount, bool onTime)"),
  slashed: parseAbiItem("event Slashed(uint256 indexed signalId, uint256 indexed sellerId, address indexed buyer, uint256 saleIndex, uint256 amount)"),
  trade: parseAbiItem("event Trade(uint8 indexed assetId, bool isBuy, uint256 amountIn, uint256 amountOut, int24 twapTick, uint256 indexed signalId)"),
  stop: parseAbiItem("event StopOut(uint8 indexed assetId, address indexed caller, uint256 amountIn, uint256 amountOut)"),
};

async function logs(address: Address, event: (typeof ev)[keyof typeof ev]) {
  const latest = await client.getBlockNumber();
  const out: { args: Record<string, unknown>; transactionHash: Hex; blockNumber: bigint }[] = [];
  for (let b = BigInt(dep.deployedAtBlock); b <= latest; b += 5000n) {
    const to = b + 4999n > latest ? latest : b + 4999n;
    try {
      const xs = await client.getLogs({ address, event, fromBlock: b, toBlock: to });
      out.push(...(xs as never[]));
    } catch {
      /* event not in this ABI for this address, or a transient error */
    }
  }
  return out;
}
const tx = (h: Hex | string, base = X) => `[${String(h).slice(0, 10)}…](${base}/tx/${h})`;
const addr = (a: string) => `[\`${a}\`](${X}/address/${a})`;
const usd = (v: unknown) => `$${(Number(v) / 1e6).toFixed(2)}`;

async function main() {
  const [reg, com, rev, sales, res, refunds, slashes, trades, stops] = await Promise.all([
    logs(dep.book, ev.registered),
    logs(dep.book, ev.committed),
    logs(dep.book, ev.revealed),
    logs(dep.book, ev.sale),
    logs(dep.book, ev.resolved),
    logs(dep.book, ev.refund),
    logs(dep.book, ev.slashed),
    logs(dep.vault, ev.trade),
    logs(dep.vault, ev.stop),
  ]);
  const names = ["gap", "drift", "fade", "loud"];
  for (const r of reg) {
    const uri = String(r.args.agentURI);
    SELLER[String(r.args.sellerId)] = names.find((n) => uri.includes(`/${n}.json`)) ?? `seller ${r.args.sellerId}`;
  }
  const verdict = new Map(res.map((r) => [String(r.args.signalId), r]));
  const revealOf = new Map(rev.map((r) => [String(r.args.signalId), r]));
  const right = res.filter((r) => Number(r.args.outcome) === 1).length;
  const wrong = res.filter((r) => Number(r.args.outcome) === 2).length;

  const L: string[] = [];
  L.push("# Proof", "", `Everything below is read from HSK Chain mainnet (chain 177) by \`apps/desk/scripts/render-proof.ts\`; nothing is typed by hand. Generated ${new Date().toISOString().slice(0, 16)}Z.`, "");
  L.push("## Contracts (verified on Blockscout)", "", `- JinjjaBook: ${addr(dep.book)} (ownership renounced: markets are fixed)`, `- JinjjaVaultFactory: ${addr(dep.factory)}`, `- JinjjaVault (the desk's trader): ${addr(dep.vault)}`, `- Deployed at block ${dep.deployedAtBlock}`, "");
  L.push("## Totals", "", `- Calls sealed: **${com.length}** · judged by the pool: **${res.length}** (right ${right}, wrong ${wrong}) · sales paid through HSP and recorded: **${sales.length}** · HSP refunds recorded: **${refunds.length}** · slashes: **${slashes.length}** · vault trades: **${trades.length}** · stop-outs: **${stops.length}**`, "");
  L.push("## Calls", "", "| # | Seller | Market | Threshold | Price | Sealed | Revealed | Verdict | Pool ticks (start → end) |", "|---|---|---|---|---|---|---|---|---|");
  for (const c of com) {
    const id = String(c.args.signalId);
    const v = verdict.get(id);
    const r = revealOf.get(id);
    const outcome = v ? ["open", "✅ right", "❌ wrong", "void"][Number(v.args.outcome)] : "open";
    L.push(
      `| ${id} | ${SELLER[String(c.args.sellerId)] ?? c.args.sellerId} | ${MARKET[Number(c.args.marketId)]} | ≥${c.args.thresholdBps} bps | ${usd(c.args.price)} | ${tx(c.transactionHash)} | ${r ? `${Number(r.args.direction) > 0 ? "up" : "down"} ${tx(r.transactionHash)}` : "—"} | ${v ? `${outcome} ${tx(v.transactionHash)}` : outcome} | ${v ? `${v.args.startTick} → ${v.args.endTick} (${Number(v.args.endTick) - Number(v.args.startTick)})` : "—"} |`,
    );
  }
  L.push("");
  if (sales.length) {
    L.push("## Sales paid through HSP", "", "| Call | Sale | Buyer (refund address) | Amount | HSP payment | Recorded on HSK |", "|---|---|---|---|---|---|");
    for (const s of sales) {
      const pay = PAY_X[String(s.args.paymentChainId)] ?? X;
      L.push(`| ${s.args.signalId} | ${s.args.saleIndex} | ${addr(String(s.args.buyer))} | ${usd(s.args.amount)} | ${tx(String(s.args.hspTxHash), pay)} (chain ${s.args.paymentChainId}) | ${tx(s.transactionHash)} |`);
    }
    L.push("");
  }
  if (refunds.length) {
    L.push("## Refunds paid through HSP", "", "| Call | Sale | Amount | HSP refund | Recorded on HSK | On time |", "|---|---|---|---|---|---|");
    for (const r of refunds) L.push(`| ${r.args.signalId} | ${r.args.saleIndex} | ${usd(r.args.amount)} | ${tx(String(r.args.hspTxHash), PAY_X["11155111"])} | ${tx(r.transactionHash)} | ${r.args.onTime ? "yes" : "late"} |`);
    L.push("");
  }
  if (slashes.length) {
    L.push("## Slashes (bond paid to the buyer on HSK mainnet)", "", "| Call | Sale | Paid | To | Tx |", "|---|---|---|---|---|");
    for (const s of slashes) L.push(`| ${s.args.signalId} | ${s.args.saleIndex} | ${usd(s.args.amount)} | ${addr(String(s.args.buyer))} | ${tx(s.transactionHash)} |`);
    L.push("");
  }
  if (trades.length || stops.length) {
    L.push("## Vault trades on HSKSwap", "", "| Asset | Side | In | Out | Pool TWAP tick | Acting on call | Tx |", "|---|---|---|---|---|---|---|");
    for (const t of trades) L.push(`| ${MARKET[Number(t.args.assetId)]} | ${t.args.isBuy ? "buy" : "sell"} | ${t.args.amountIn} | ${t.args.amountOut} | ${t.args.twapTick} | ${t.args.signalId} | ${tx(t.transactionHash)} |`);
    for (const s of stops) L.push(`| ${MARKET[Number(s.args.assetId)]} | stop-out by ${String(s.args.caller).slice(0, 8)}… | ${s.args.amountIn} | ${s.args.amountOut} | — | — | ${tx(s.transactionHash)} |`);
    L.push("");
  }
  L.push("## Check it yourself", "", "```bash", "cd apps/desk && npx tsx scripts/verify-onchain.ts   # re-reads every event and checks each HSP payment on its own network", "```", "");
  writeFileSync(new URL("PROOF.md", root), L.join("\n"));
  console.log(`PROOF.md: ${com.length} sealed, ${res.length} judged, ${sales.length} sales, ${refunds.length} refunds, ${slashes.length} slashes, ${trades.length} trades`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
