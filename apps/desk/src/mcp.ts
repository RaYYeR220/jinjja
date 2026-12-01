import type { Express } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { getAddress, type Hex } from "viem";
import { z } from "zod";
import { fromUsd6, hashCall } from "@jinjja/sdk";
import type { Ctx } from "./context.ts";
import type { SignalRow } from "./lib/db.ts";
import { MARKETS } from "./lib/markets.ts";
import type { SellerAgent } from "./agents/seller.ts";
import type { TraderAgent } from "./agents/trader.ts";
import type { Keeper } from "./keeper.ts";

const text = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2) }] });
const fail = (m: string) => ({ content: [{ type: "text" as const, text: m }], isError: true });

/**
 * MCP server for outside agents: browse sealed calls, get HSP payment terms from the seller, claim
 * the reveal after paying through HSP with your own wallet, check records, and resolve due calls.
 */
export function buildMcp(ctx: Ctx, sellers: SellerAgent[], _trader: TraderAgent, keeper: Keeper) {
  const s = new McpServer({ name: "jinjja", version: "0.1.0" });
  const bySeller = (k: string) => sellers.find((x) => x.key === k);
  const row = (id: number) => ctx.db.prepare("SELECT * FROM signals WHERE id = ?").get(id) as SignalRow | undefined;
  const pub = (r: SignalRow) => ({
    id: r.id,
    seller: r.seller,
    market: MARKETS[r.market_id]!.pair,
    thresholdBps: r.threshold_bps,
    priceUsd: fromUsd6(BigInt(r.price_usd6)),
    saleEnd: r.sale_end,
    resolveAt: r.resolve_at,
    commitHash: r.commit_hash,
    teaser: r.teaser,
    outcome: ["open", "right", "wrong", "void"][r.outcome],
    direction: r.reveal_tx || r.outcome !== 0 ? r.direction : null,
  });

  s.registerTool("list_calls", { description: "Sealed calls currently on sale (direction hidden) and recent judged calls", inputSchema: { limit: z.number().int().min(1).max(50).optional() } }, async ({ limit }) => {
    const rows = ctx.db.prepare("SELECT * FROM signals ORDER BY id DESC LIMIT ?").all(limit ?? 20) as unknown as SignalRow[];
    return text(rows.map(pub));
  });

  s.registerTool("get_call", { description: "One call with its on-chain state", inputSchema: { signalId: z.number().int() } }, async ({ signalId }) => {
    const r = row(signalId);
    if (!r) return fail("unknown call");
    return text({ ...pub(r), onchain: await ctx.book.signal(signalId) });
  });

  s.registerTool("seller_record", { description: "A seller's on-chain record: calls, right, wrong, refunded, slashed, bond", inputSchema: { seller: z.enum(["gap", "drift", "fade", "loud"]) } }, async ({ seller }) => {
    const a = bySeller(seller);
    if (!a) return fail("unknown seller");
    const on = await ctx.book.seller(a.account.address);
    return text({ seller, persona: a.persona, operator: a.account.address, record: on ?? null });
  });

  s.registerTool(
    "quote_call",
    {
      description: "Ask the seller for HSP payment terms for a call. Pay the returned flow through HSP Agentic Payment with your own wallet, then call claim_call.",
      inputSchema: { signalId: z.number().int(), buyer: z.string().describe("HSK-mainnet address that receives a slashed bond"), payer: z.string().describe("address that pays through HSP and gets HSP refunds") },
    },
    async ({ signalId, buyer, payer }) => {
      const r = row(signalId);
      const a = r && bySeller(r.seller);
      if (!r || !a) return fail("unknown call");
      try {
        return text(await a.quote({ signalId, buyer: getAddress(buyer), payer: getAddress(payer) }));
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );

  s.registerTool("claim_call", { description: "After your HSP payment settles, get the sealed direction and salt (checked by the seller with HSP, not with you)", inputSchema: { flowId: z.string() } }, async ({ flowId }) => {
    const sale = ctx.db.prepare("SELECT signal_id FROM sales WHERE flow_id = ?").get(flowId) as { signal_id: number } | undefined;
    const r = sale && row(sale.signal_id);
    const a = r && bySeller(r.seller);
    if (!a) return fail("unknown order");
    try {
      return text(await a.deliver(flowId));
    } catch (e) {
      return fail((e as Error).message);
    }
  });

  s.registerTool(
    "hash_call",
    { description: "Compute the seal for (seller operator, market, direction, salt) to verify a reveal yourself", inputSchema: { operator: z.string(), marketId: z.number().int(), direction: z.union([z.literal(1), z.literal(-1)]), salt: z.string() } },
    async ({ operator, marketId, direction, salt }) =>
      text({ commitHash: hashCall({ chainId: ctx.cfg.deployment.chainId, book: ctx.cfg.deployment.book, operator: getAddress(operator), marketId, direction, salt: salt as Hex }) }),
  );

  s.registerTool("resolve_call", { description: "Judge a call whose horizon has passed, from the HSKSwap pool's own TWAP (anyone may do this)", inputSchema: { signalId: z.number().int() } }, async ({ signalId }) => {
    try {
      return text(await keeper.resolve(signalId, "mcp"));
    } catch (e) {
      return fail((e as Error).message);
    }
  });

  s.registerTool("markets", { description: "HSKSwap markets the book judges calls on", inputSchema: {} }, async () => text(MARKETS.map((m) => ({ id: m.id, pair: m.pair, pool: m.pool }))));
  return s;
}

export function mountMcp(app: Express, ctx: Ctx, sellers: SellerAgent[], trader: TraderAgent, keeper: Keeper) {
  app.post("/mcp", async (req, res) => {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const mcp = buildMcp(ctx, sellers, trader, keeper);
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.get("/mcp", (_req, res) => res.status(405).json({ error: "POST only (stateless Streamable HTTP)" }));
}
