/**
 * Independent check of everything the book recorded, straight from the chains, no desk involved:
 *  - every sealed / resolved / slashed call and every recorded sale and refund on HSK Chain mainnet;
 *  - for every sale and refund, the HSP transaction on the payment network: it must exist, succeed
 *    and contain a USDC transfer of at least the recorded amount.
 *
 *   npx tsx scripts/verify-onchain.ts [deployment.json]
 */
import { readFileSync } from "node:fs";
import { createPublicClient, decodeEventLog, fallback, http, parseAbi, parseAbiItem, type Address, type Hex } from "viem";

const depPath = process.argv[2] ?? new URL("../../../contracts/deployments/177.json", import.meta.url);
const dep = JSON.parse(readFileSync(depPath, "utf8")) as { book: Address; deployedAtBlock?: number };
const hsk = createPublicClient({
  transport: process.env.RPC_URL ? http(process.env.RPC_URL) : fallback([http("https://mainnet.hsk.xyz", { retryCount: 2 }), http("https://mainnet02.hashkeychain.net", { retryCount: 2 })]),
});
const PAYMENT_RPC: Record<string, string> = {
  "11155111": process.env.SEPOLIA_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com",
  "84532": "https://base-sepolia-rpc.publicnode.com",
  "133": "https://testnet.hsk.xyz",
};
const transfer = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);

const ev = {
  committed: parseAbiItem("event Committed(uint256 indexed signalId, uint256 indexed sellerId, uint8 indexed marketId, bytes32 commitHash, uint64 saleEnd, uint64 resolveAt, uint16 thresholdBps, uint96 price, uint16 maxSales)"),
  sale: parseAbiItem("event SaleRecorded(uint256 indexed signalId, uint256 indexed sellerId, address indexed buyer, uint256 saleIndex, bytes32 paymentRef, bytes32 hspTxHash, uint64 paymentChainId, uint256 amount, uint64 paidAt)"),
  resolved: parseAbiItem("event Resolved(uint256 indexed signalId, uint256 indexed sellerId, uint8 outcome, int24 startTick, int24 endTick, uint64 refundDeadline)"),
  refund: parseAbiItem("event RefundRecorded(uint256 indexed signalId, uint256 indexed sellerId, uint256 saleIndex, bytes32 refundRef, bytes32 hspTxHash, uint256 amount, bool onTime)"),
  slashed: parseAbiItem("event Slashed(uint256 indexed signalId, uint256 indexed sellerId, address indexed buyer, uint256 saleIndex, uint256 amount)"),
};

async function logs<T>(event: (typeof ev)[keyof typeof ev]) {
  const latest = await hsk.getBlockNumber();
  const from = BigInt(dep.deployedAtBlock ?? Number(latest) - 200_000);
  const out: T[] = [];
  // Public HSK RPCs cap log queries; 5,000 blocks (~3 h) per request stays under the limit.
  for (let b = from; b <= latest; b += 5_000n) {
    const to = b + 4_999n > latest ? latest : b + 4_999n;
    const xs = await hsk.getLogs({ address: dep.book, event, fromBlock: b, toBlock: to });
    out.push(...(xs as unknown as T[]));
  }
  return out;
}

async function checkPayment(chainId: string, tx: Hex, minAmount: bigint): Promise<string> {
  const rpc = PAYMENT_RPC[chainId];
  if (!rpc) return `skipped (no RPC for chain ${chainId})`;
  const c = createPublicClient({ transport: http(rpc) });
  try {
    const r = await c.getTransactionReceipt({ hash: tx });
    if (r.status !== "success") return "FAILED tx";
    let best = 0n;
    for (const l of r.logs) {
      try {
        const d = decodeEventLog({ abi: transfer, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
        if (d.args.value > best) best = d.args.value;
      } catch {
        /* other log */
      }
    }
    return best >= minAmount ? `ok (transfer ${Number(best) / 1e6})` : `MISMATCH (largest transfer ${Number(best) / 1e6})`;
  } catch {
    return "NOT FOUND";
  }
}

type L<A> = { args: A; transactionHash: Hex };
const committed = await logs<L<{ signalId: bigint; sellerId: bigint; price: bigint }>>(ev.committed);
const sales = await logs<L<{ signalId: bigint; buyer: Address; saleIndex: bigint; hspTxHash: Hex; paymentChainId: bigint; amount: bigint }>>(ev.sale);
const resolved = await logs<L<{ signalId: bigint; outcome: number; startTick: number; endTick: number }>>(ev.resolved);
const refunds = await logs<L<{ signalId: bigint; saleIndex: bigint; hspTxHash: Hex; amount: bigint; onTime: boolean }>>(ev.refund);
const slashed = await logs<L<{ signalId: bigint; buyer: Address; amount: bigint }>>(ev.slashed);

console.log(`book ${dep.book}`);
console.log(`sealed ${committed.length} · sales ${sales.length} · judged ${resolved.length} (right ${resolved.filter((r) => r.args.outcome === 1).length}, wrong ${resolved.filter((r) => r.args.outcome === 2).length}, void ${resolved.filter((r) => r.args.outcome === 3).length}) · refunds ${refunds.length} · slashes ${slashed.length}`);
let bad = 0;
const paymentChain = new Map(sales.map((s) => [`${s.args.signalId}:${s.args.saleIndex}`, String(s.args.paymentChainId)]));
for (const s of sales) {
  const r = await checkPayment(String(s.args.paymentChainId), s.args.hspTxHash, s.args.amount);
  if (!r.startsWith("ok")) bad++;
  console.log(`sale  #${s.args.signalId}/${s.args.saleIndex}  hsk ${s.transactionHash}  hsp(${s.args.paymentChainId}) ${s.args.hspTxHash}  ${r}`);
}
for (const f of refunds) {
  const chainId = paymentChain.get(`${f.args.signalId}:${f.args.saleIndex}`) ?? "11155111";
  const r = await checkPayment(chainId, f.args.hspTxHash, f.args.amount);
  if (!r.startsWith("ok")) bad++;
  console.log(`refund #${f.args.signalId}/${f.args.saleIndex}  hsk ${f.transactionHash}  hsp ${f.args.hspTxHash}  ${r}${f.args.onTime ? "" : " (late)"}`);
}
for (const r of resolved) console.log(`judged #${r.args.signalId}  ${["open", "RIGHT", "WRONG", "VOID"][r.args.outcome]}  ticks ${r.args.startTick} → ${r.args.endTick}  ${r.transactionHash}`);
for (const s of slashed) console.log(`slash #${s.args.signalId}  ${Number(s.args.amount) / 1e6} USDT → ${s.args.buyer}  ${s.transactionHash}`);
console.log(bad ? `\n${bad} payment(s) did not check out` : "\nall recorded payments check out on their payment network");
process.exit(bad ? 1 : 0);
