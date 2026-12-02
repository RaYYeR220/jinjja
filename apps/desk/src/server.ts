import { clock } from "./lib/clock.ts";
import { randomUUID } from "node:crypto";
import express, { type Request, type Response } from "express";
import { A2A_PROTOCOL_VERSION, type AgentCard } from "@a2a-js/sdk";
import { DefaultRequestHandler, InMemoryTaskStore } from "@a2a-js/sdk/server";
import { agentCardHandler, jsonRpcHandler, UserBuilder } from "@a2a-js/sdk/server/express";
import { fromUsd6, Outcome } from "@jinjja/sdk";
import type { Ctx } from "./context.ts";
import { onEvent, logEvent, scrubJson, type SaleRow, type SignalRow } from "./lib/db.ts";
import { MARKETS, snapshot } from "./lib/markets.ts";
import { EXTENSIONS } from "./agents/a2a.ts";
import { SellerExecutor, type SellerAgent } from "./agents/seller.ts";
import type { TraderAgent } from "./agents/trader.ts";
import type { Keeper } from "./keeper.ts";
import { chat } from "./chat.ts";
import { chainHealth, type ChainHealth } from "./lib/health.ts";
import { recentSwaps, type PoolSwaps } from "./lib/swaps.ts";

const OUTCOME = ["open", "right", "wrong", "void"] as const;

export function agentCard(ctx: Ctx, id: string, name: string, description: string, skills: AgentCard["skills"]): AgentCard {
  const url = `${ctx.cfg.publicUrl}/a2a/${id}`;
  return {
    name,
    description,
    supportedInterfaces: [{ url, protocolBinding: "JSONRPC", tenant: "", protocolVersion: A2A_PROTOCOL_VERSION }],
    provider: { organization: "Jinjja", url: ctx.cfg.publicUrl },
    version: "1.0.0",
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extendedAgentCard: false,
      extensions: [
        {
          uri: EXTENSIONS.jinjja,
          description: "Sealed trading calls: sealed on HSK Chain before sale, paid through HSP, judged by the HSKSwap pool TWAP, refunded or slashed when wrong",
          required: true,
          params: { chainId: ctx.cfg.deployment.chainId, book: ctx.cfg.deployment.book, hsp: { merchantName: ctx.cfg.hsp.merchantName, network: ctx.cfg.hsp.network } },
        },
      ],
    },
    securitySchemes: {},
    securityRequirements: [],
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    skills,
    documentationUrl: `${ctx.cfg.publicUrl}/docs`,
    signatures: [],
    iconUrl: "",
  } as AgentCard;
}

/** Simple fixed-window per-IP limiter for the public demo endpoints. */
function limiter(perHour: number) {
  const hits = new Map<string, number[]>();
  return (ip: string) => {
    const now = Date.now();
    const xs = (hits.get(ip) ?? []).filter((t) => now - t < 3_600_000);
    if (xs.length >= perHour) return false;
    xs.push(now);
    hits.set(ip, xs);
    return true;
  };
}

interface Run {
  id: string;
  signalId: number;
  steps: unknown[];
  waiting?: "sign" | "submit";
  approve?: (ok: boolean) => void;
  done?: boolean;
  error?: string;
  result?: unknown;
}

export function createServer(ctx: Ctx, sellers: SellerAgent[], trader: TraderAgent, keeper: Keeper) {
  const app = express();
  app.set("trust proxy", true);
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "content-type, a2a-version, a2a-extensions, mcp-session-id");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") return void res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: "256kb" }));

  /* ------------------------------------------------------------ A2A agents */
  for (const s of sellers) {
    const card = agentCard(ctx, s.key, `${s.persona.name} (Jinjja seller)`, s.persona.tagline, [
      { id: "buy_call", name: "Buy a sealed call", description: "Send jinjja.buy {signalId, buyer, payer}; get HSP payment terms; pay; send jinjja.paid {flowId}; get the direction + salt", tags: ["trading", "hsp", "a2a"], examples: [], inputModes: [], outputModes: [], securityRequirements: [] },
      { id: "refund", name: "Refund a wrong call", description: "Send jinjja.refund with an HSP order opened by the buyer; the seller pays it through HSP", tags: ["refund", "hsp"], examples: [], inputModes: [], outputModes: [], securityRequirements: [] },
    ] as never);
    const handler = new DefaultRequestHandler(card, new InMemoryTaskStore(), new SellerExecutor(s));
    app.use(`/a2a/${s.key}/.well-known/agent-card.json`, agentCardHandler({ agentCardProvider: handler }));
    app.use(`/a2a/${s.key}`, jsonRpcHandler({ requestHandler: handler, userBuilder: UserBuilder.noAuthentication }));
  }

  /* ------------------------------------------------------------ ERC-8004 registration files */
  app.get("/agents/:key.json", (req, res) => {
    const s = sellers.find((x) => x.key === req.params.key);
    const isTrader = req.params.key === "trader";
    if (!s && !isTrader) return void res.status(404).json({ error: "unknown agent" });
    res.json({
      type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
      name: s ? s.persona.name : "Jinjja trader",
      description: s ? s.persona.tagline : "Buys sealed calls through HSP and trades them on HSKSwap inside an on-chain risk vault.",
      services: s
        ? [{ name: "A2A", endpoint: `${ctx.cfg.publicUrl}/a2a/${s.key}/.well-known/agent-card.json`, version: "1.0" }, { name: "MCP", endpoint: `${ctx.cfg.publicUrl}/mcp`, version: "2025-06-18" }]
        : [{ name: "MCP", endpoint: `${ctx.cfg.publicUrl}/mcp`, version: "2025-06-18" }],
      active: true,
      supportedTrust: ["reputation"],
      jinjja: { book: ctx.cfg.deployment.book, chainId: ctx.cfg.deployment.chainId, operator: s ? s.account.address : trader.account.address },
    });
  });

  /* ------------------------------------------------------------ read API */
  const signalView = (s: SignalRow) => {
    const sales = ctx.db.prepare("SELECT * FROM sales WHERE signal_id = ? ORDER BY id").all(s.id) as unknown as SaleRow[];
    const now = clock.now();
    const open = s.outcome === Outcome.Open;
    return {
      id: s.id,
      seller: s.seller,
      market: MARKETS[s.market_id]!.pair,
      marketId: s.market_id,
      thresholdBps: s.threshold_bps,
      priceUsd: fromUsd6(BigInt(s.price_usd6)),
      maxSales: s.max_sales,
      confidence: s.confidence,
      teaser: s.teaser,
      commitHash: s.commit_hash,
      committedAt: s.committed_at,
      saleEnd: s.sale_end,
      resolveAt: s.resolve_at,
      onSale: open && now < s.sale_end - 150,
      refundDeadline: s.refund_deadline,
      reservedUntil: s.reserved_until && s.reserved_until > now ? s.reserved_until : null,
      // The direction is public only once revealed on chain (or the call is over).
      direction: s.reveal_tx || !open ? s.direction : null,
      outcome: OUTCOME[s.outcome],
      startTick: s.start_tick,
      endTick: s.end_tick,
      moveBps: s.start_tick !== null && s.end_tick !== null ? s.end_tick - s.start_tick : null,
      tx: { commit: s.commit_tx, reveal: s.reveal_tx, resolve: s.resolve_tx },
      sales: sales.map((x) => ({
        id: x.id,
        saleIndex: x.sale_index,
        buyer: x.buyer,
        amountUsd: fromUsd6(BigInt(x.amount_usd6)),
        status: x.status,
        hspTx: x.hsp_tx,
        hspNetwork: x.hsp_network,
        recordTx: x.record_tx,
        refund: { status: x.refund_status, hspTx: x.refund_hsp_tx, recordTx: x.refund_record_tx, refused: !!x.refund_refused },
        slashTx: x.slash_tx,
      })),
    };
  };

  app.get("/api/state", async (_req, res) => {
    const signals = (ctx.db.prepare("SELECT * FROM signals ORDER BY id DESC LIMIT 60").all() as unknown as SignalRow[]).map(signalView);
    const sellerViews = await Promise.all(
      sellers.map(async (s) => {
        const on = await ctx.book.seller(s.account.address).catch(() => undefined);
        return {
          key: s.key,
          name: s.persona.name,
          tagline: s.persona.tagline,
          operator: s.account.address,
          refuses: ctx.cfg.refusers.includes(s.key),
          bondUsd: on ? fromUsd6(on.bond) : 0,
          lockedUsd: on ? fromUsd6(on.locked) : 0,
          stats: on
            ? Object.fromEntries(Object.entries(on.stats).map(([k, v]) => [k, Number(v)]))
            : null,
          card: `${ctx.cfg.publicUrl}/a2a/${s.key}/.well-known/agent-card.json`,
        };
      }),
    );
    const trades = ctx.db.prepare("SELECT * FROM trades ORDER BY id DESC LIMIT 40").all();
    const decisions = ctx.db.prepare("SELECT * FROM decisions ORDER BY id DESC LIMIT 40").all();
    res.json({
      serverTime: clock.now(),
      chainId: ctx.cfg.deployment.chainId,
      book: ctx.cfg.deployment.book,
      vault: ctx.cfg.deployment.vault ?? null,
      explorer: ctx.cfg.explorer,
      hsp: { network: ctx.cfg.hsp.network, explorer: ctx.cfg.hsp.explorer, merchantName: ctx.cfg.hsp.merchantName },
      sellers: sellerViews,
      signals,
      trades,
      decisions,
      vaultState: ctx.vault ? await ctx.vault.state().catch(() => null) : null,
    });
  });

  let health: ChainHealth | undefined;
  app.get("/api/health/chain", async (_req, res) => {
    if (!health || Date.now() - health.at > 60_000) health = await chainHealth(ctx.pub);
    res.json(health);
  });

  // Swaps are refreshed in the background so the landing never waits on the explorer.
  let swaps: { at: number; pools: PoolSwaps[] } | undefined;
  const refreshSwaps = async () => {
    try {
      swaps = { at: Date.now(), pools: await recentSwaps("https://hsk.blockscout.com", ctx.pub) };
    } catch {
      /* keep the last good copy */
    }
  };
  void refreshSwaps();
  setInterval(() => void refreshSwaps(), 45_000).unref();
  app.get("/api/swaps", async (_req, res) => {
    if (!swaps) await refreshSwaps();
    res.json(swaps ?? { at: Date.now(), pools: [] });
  });

  app.get("/api/signals/:id", (req, res) => {
    const s = ctx.db.prepare("SELECT * FROM signals WHERE id = ?").get(Number(req.params.id)) as SignalRow | undefined;
    if (!s) return void res.status(404).json({ error: "not found" });
    const events = (ctx.db.prepare("SELECT * FROM events WHERE ref = ? ORDER BY id").all(String(s.id)) as { json: string }[]).map((e) => ({ ...e, json: scrubJson(e.json) }));
    res.json({ ...signalView(s), events });
  });

  app.get("/api/markets", async (_req, res) => {
    const snaps = await Promise.all(MARKETS.map((m) => snapshot(ctx.pub, m).catch(() => null)));
    res.json(snaps.filter(Boolean).map((x) => ({ ...x!, market: x!.market.pair, closes: x!.closes.slice(-60) })));
  });

  app.get("/api/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();
    const since = Number(req.query.since ?? 0);
    const backlog = ctx.db.prepare("SELECT * FROM events WHERE id > ? ORDER BY id DESC LIMIT 80").all(since) as { id: number; kind: string; ref: string; json: string; at: number }[];
    for (const e of backlog.reverse()) res.write(`id: ${e.id}\ndata: ${JSON.stringify({ id: e.id, kind: e.kind, ref: e.ref, data: JSON.parse(scrubJson(e.json)), at: e.at })}\n\n`);
    const off = onEvent((e) => res.write(`id: ${e.id}\ndata: ${JSON.stringify(e)}\n\n`));
    const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
    req.on("close", () => {
      off();
      clearInterval(ping);
    });
  });

  /* ------------------------------------------------------------ judge-driven demo */
  const runs = new Map<string, Run>();
  const buyLimit = limiter(ctx.cfg.demo.buysPerIpPerHour);
  const actLimit = limiter(ctx.cfg.demo.tradesPerIpPerHour * 3);

  const askLimit = limiter(Number(process.env.DEMO_ASKS_PER_IP_PER_HOUR ?? 3));
  /** Ask a seller for a call right now: it is sealed on chain and reserved for this visitor's sale window. */
  app.post("/api/demo/ask", async (req: Request, res: Response) => {
    const want = typeof req.body?.seller === "string" ? req.body.seller : undefined;
    const pool = sellers.filter((s) => (!want || s.key === want) && s.freeMarkets(true).length > 0);
    if (!pool.length) {
      const next = (want
        ? ctx.db.prepare("SELECT MIN(resolve_at) AS t FROM signals WHERE outcome = 0 AND seller = ?").get(want)
        : ctx.db.prepare("SELECT MIN(resolve_at) AS t FROM signals WHERE outcome = 0").get()) as { t: number | null };
      return void res.status(409).json({ error: want ? `${want} already has a call open` : "every seller has a call open right now", nextFreeAt: next.t });
    }
    if (!askLimit(req.ip ?? "?")) return void res.status(429).json({ error: "demo limit reached for this hour" });
    const seller = pool[Math.floor(Math.random() * pool.length)]!;
    try {
      const signalId = await seller.sealOnRequest(req.ip ?? "?");
      res.json({ signalId, seller: seller.key });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message.slice(0, 300) });
    }
  });

  /** Visitor buys a call with the desk's trader wallet. The visitor is the human who approves signing and submission. */
  app.post("/api/demo/buy", async (req: Request, res: Response) => {
    const signalId = Number(req.body?.signalId);
    const s = ctx.db.prepare("SELECT * FROM signals WHERE id = ?").get(signalId) as SignalRow | undefined;
    if (!s) return void res.status(404).json({ error: "unknown call" });
    if (s.reserved_until && s.reserved_until > clock.now() && s.reserved_by !== (req.ip ?? "?")) return void res.status(409).json({ error: "this call is reserved for the visitor who asked for it" });
    if (!buyLimit(req.ip ?? "?")) return void res.status(429).json({ error: "demo limit reached for this hour" });
    const d = await trader.evaluate(s, { visitor: true });
    if (d.action !== "buy") return void res.status(409).json({ error: "the trader's policy refuses this call", decision: d });
    const run: Run = { id: randomUUID(), signalId, steps: [] };
    runs.set(run.id, run);
    res.json({ runId: run.id, decision: d });
    const waitFor = (stage: "sign" | "submit") =>
      new Promise<boolean>((resolve) => {
        run.waiting = stage;
        run.approve = (ok) => {
          run.waiting = undefined;
          resolve(ok);
        };
        setTimeout(() => {
          if (run.waiting === stage) {
            run.waiting = undefined;
            resolve(false);
          }
        }, 120_000);
      });
    trader
      .buy(s, { approve: (stage) => waitFor(stage), onStep: (st) => run.steps.push({ at: Date.now(), ...(st as object) }) })
      .then(async (r) => {
        run.result = r;
        logEvent(ctx.db, "bought", s.id, { seller: s.seller, hspTx: r.hspTx, direction: r.direction, by: "visitor" });
        const act = await trader.act(s, r.direction, Math.min(ctx.cfg.demo.maxTradeUsd, ctx.cfg.trader_policy.tradeUsd));
        run.steps.push({ at: Date.now(), kind: "trade", ...act });
      })
      .catch((e) => (run.error = (e as Error).message))
      .finally(() => (run.done = true));
  });

  app.get("/api/demo/runs/:id", (req, res) => {
    const r = runs.get(req.params.id);
    if (!r) return void res.status(404).json({ error: "unknown run" });
    const { approve: _a, ...view } = r;
    res.json(view);
  });

  app.post("/api/demo/runs/:id/approve", (req, res) => {
    const r = runs.get(req.params.id);
    if (!r?.approve || !r.waiting) return void res.status(409).json({ error: "nothing to approve" });
    r.approve(req.body?.ok !== false);
    res.json({ ok: true });
  });

  /** Anyone may resolve a due call or slash an unrefunded wrong one; the desk pays the gas. */
  app.post("/api/demo/resolve", async (req, res) => {
    if (!actLimit(req.ip ?? "?")) return void res.status(429).json({ error: "demo limit reached for this hour" });
    try {
      res.json(await keeper.resolve(Number(req.body?.signalId), "visitor"));
    } catch (e) {
      res.status(400).json({ error: (e as Error).message.slice(0, 300) });
    }
  });

  app.post("/api/demo/slash", async (req, res) => {
    if (!actLimit(req.ip ?? "?")) return void res.status(429).json({ error: "demo limit reached for this hour" });
    try {
      res.json({ tx: await keeper.slash(Number(req.body?.signalId), Number(req.body?.saleIndex ?? 0), "visitor") });
    } catch (e) {
      res.status(400).json({ error: (e as Error).message.slice(0, 300) });
    }
  });

  /* ------------------------------------------------------------ conversational desk (Track 1) */
  const chatWriteLimit = limiter(Number(process.env.DEMO_RISK_CHANGES_PER_IP_PER_HOUR ?? 3));
  app.post("/api/chat", async (req, res) => {
    try {
      const ip = req.ip ?? "?";
      res.json(await chat(ctx, trader, String(req.body?.message ?? "").slice(0, 600), { ip, canWrite: () => chatWriteLimit(ip) }));
    } catch (e) {
      res.status(400).json({ error: (e as Error).message.slice(0, 300) });
    }
  });

  app.get("/health", (_req, res) => res.json({ ok: true, chainId: ctx.cfg.deployment.chainId, book: ctx.cfg.deployment.book }));
  return app;
}
