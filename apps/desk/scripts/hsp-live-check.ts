/**
 * Live check against the HSP Agentic Payment MCP (run from the allowlisted host):
 * tools + schemas, chain config, and optionally one real A2A payment between two desk wallets.
 *
 *   npx tsx scripts/hsp-live-check.ts            # discovery only
 *   PAY=0.05 npx tsx scripts/hsp-live-check.ts   # also: SELLER_GAP opens an order, TRADER pays it
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { HspClient, openOrder, payOrder, selectToken } from "@jinjja/hsp";

const url = process.env.HSP_MCP_URL ?? "https://mcp-qa.hashkeymerchant.com/";
const merchantName = process.env.HSP_MERCHANT_NAME ?? "Jinjja";
const trace: unknown[] = [];
const hsp = new HspClient({ url, merchantName, onEvent: (e) => trace.push(e) });

const tools = await hsp.tools();
console.log("tools:", tools.map((t) => t.name).join(", "));
const cfg = await hsp.chainConfig();
console.log("tokens:", cfg.tokens.map((t) => `${t.network}/${t.symbol}/${t.protocol}`).join(", "));
mkdirSync("results", { recursive: true });
writeFileSync("results/hsp-discovery.json", JSON.stringify({ at: new Date().toISOString(), url, tools, chainConfig: cfg.raw }, null, 2));

if (process.env.PAY) {
  const token = selectToken(cfg.tokens, { network: process.env.HSP_NETWORK ?? "sepolia", symbol: process.env.HSP_COIN ?? "USDC" });
  const seller = privateKeyToAccount(process.env.SELLER_GAP_KEY as Hex);
  const buyer = privateKeyToAccount(process.env.TRADER_KEY as Hex);
  const amount = process.env.PAY;
  const order = await openOrder(hsp, { id: `jinjja-check-${Date.now()}`, payTo: seller.address, amountUsd: amount, label: "Jinjja live check", token, ttlSeconds: 900 });
  console.log("order:", order);
  const raw = BigInt(Math.round(Number(amount) * 10 ** token.decimals));
  const res = await payOrder(hsp, {
    flowId: order.flowId,
    paymentRequestId: order.paymentRequestId,
    account: buyer,
    expect: { payTo: seller.address, token, maxRaw: (raw * 102n) / 100n + 5000n, minRaw: raw },
    approve: (stage, q) => {
      console.log(`approve ${stage}: pay_to ${q.pay_to} payer ${q.payer} token_total_raw ${q.token_total_raw}`);
      return true;
    },
    onStep: (s) => console.log("step:", s.kind, s.kind === "status" ? s.state.status : ""),
    pollMs: 15_000,
  });
  console.log("result:", { status: res.state.status, attributionVerified: res.state.attributionVerified, tx: res.state.txHash, network: res.state.network });
}
writeFileSync("results/hsp-trace.json", JSON.stringify(trace, null, 2));
await hsp.close();
