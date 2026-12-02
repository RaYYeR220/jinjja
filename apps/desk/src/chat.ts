import type { Ctx } from "./context.ts";
import type { TraderAgent } from "./agents/trader.ts";
import { complete, extractJson } from "./lib/llm.ts";
import { MARKETS } from "./lib/markets.ts";
import { logEvent } from "./lib/db.ts";
import type { RiskPatch } from "./lib/vault.ts";

type Intent =
  | { intent: "status" }
  | { intent: "sellers" }
  | { intent: "explain"; signalId?: number }
  | { intent: "set_risk"; appetite?: "low" | "medium" | "high"; maxTradeUsd?: number; minutesBetweenTrades?: number; assets?: string[]; stopLossPct?: number }
  | { intent: "pause" }
  | { intent: "resume" }
  | { intent: "help" };

const APPETITE: Record<"low" | "medium" | "high", RiskPatch & { minEdge: number }> = {
  low: { maxTradeUsd: 0.2, maxExposureBps: 2000, maxDailyLossBps: 300, stopLossBps: 150, minEdge: 0.08 },
  medium: { maxTradeUsd: 0.4, maxExposureBps: 4000, maxDailyLossBps: 600, stopLossBps: 300, minEdge: 0.03 },
  high: { maxTradeUsd: 0.8, maxExposureBps: 7000, maxDailyLossBps: 1200, stopLossBps: 600, minEdge: 0 },
};

/** Deterministic parser: always available, and the model's parse is checked against the same schema. */
function parseRules(m: string): Intent {
  const s = m.toLowerCase();
  const num = (re: RegExp) => {
    const x = re.exec(s);
    return x ? Number(x[1]) : undefined;
  };
  if (/\b(pause|stop|kill)\b/.test(s)) return { intent: "pause" };
  if (/\b(resume|unpause|start again)\b/.test(s)) return { intent: "resume" };
  if (/why|explain|reason/.test(s)) return { intent: "explain", signalId: num(/#?(\d+)/) };
  if (/seller|who is|record|best/.test(s)) return { intent: "sellers" };
  const appetite = /\b(low|conservative|safe)\b/.test(s) ? "low" : /\b(high|aggressive|degen)\b/.test(s) ? "high" : /\b(medium|normal|balanced)\b/.test(s) ? "medium" : undefined;
  const maxTradeUsd = num(/\$\s*(\d+(?:\.\d+)?)/) ?? num(/size\D*(\d+(?:\.\d+)?)/);
  const minutes = num(/every\s+(\d+)\s*min/) ?? num(/(\d+)\s*min/);
  const stopLossPct = num(/stop[- ]?loss\D*(\d+(?:\.\d+)?)\s*%/);
  const assets = MARKETS.map((x) => x.symbol).filter((sym) => new RegExp(`\\b${sym.toLowerCase()}\\b`).test(s));
  if (appetite || maxTradeUsd !== undefined || minutes !== undefined || stopLossPct !== undefined || (assets.length && /only|just|trade/.test(s)))
    return { intent: "set_risk", appetite, maxTradeUsd, minutesBetweenTrades: minutes, assets: assets.length ? assets : undefined, stopLossPct };
  if (/position|pnl|p&l|profit|loss|status|how|balance/.test(s)) return { intent: "status" };
  return { intent: "help" };
}

async function parse(m: string): Promise<{ intent: Intent; by: "model" | "rules" }> {
  const r = await complete(
    [
      {
        role: "system",
        content:
          'Map the user message to JSON for a trading desk. Shape: {"intent":"status"|"sellers"|"explain"|"set_risk"|"pause"|"resume"|"help", "signalId"?:number, "appetite"?:"low"|"medium"|"high", "maxTradeUsd"?:number, "minutesBetweenTrades"?:number, "assets"?:("HSK"|"ETH"|"BTC")[], "stopLossPct"?:number}. JSON only.',
      },
      { role: "user", content: m },
    ],
    { maxTokens: 120, temperature: 0, json: true },
  );
  if (r) {
    try {
      const j = extractJson(r.text) as Intent;
      if (["status", "sellers", "explain", "set_risk", "pause", "resume", "help"].includes(j.intent)) return { intent: j, by: "model" };
    } catch {
      /* fall through */
    }
  }
  return { intent: parseRules(m), by: "rules" };
}

export async function chat(ctx: Ctx, trader: TraderAgent, message: string, meta: { ip: string; canWrite?: () => boolean }) {
  const { intent, by } = await parse(message);
  const vault = ctx.vault;
  let reply = "";
  let data: unknown = undefined;

  switch (intent.intent) {
    case "status": {
      const st = vault ? await vault.state() : null;
      const bought = ctx.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount_usd6),0) AS usd FROM sales WHERE payer = ?").get(trader.payer) as { n: number; usd: number };
      const judged = ctx.db
        .prepare("SELECT s.outcome, COUNT(*) AS n FROM sales x JOIN signals s ON s.id = x.signal_id WHERE x.payer = ? GROUP BY s.outcome")
        .all(trader.payer) as { outcome: number; n: number }[];
      const by = Object.fromEntries(judged.map((j) => [["open", "right", "wrong", "void"][j.outcome], j.n]));
      data = { vault: st, calls: { bought: bought.n, spentUsd: bought.usd / 1e6, ...by } };
      reply = st
        ? `Vault NAV $${st.navUsd.toFixed(3)} (USDT $${st.usdtUsd.toFixed(3)}${st.positions.map((p) => `, ${p.symbol} $${p.valueUsd.toFixed(3)}`).join("")}). ` +
          `Today: ${st.pnlTodayUsd >= 0 ? "+" : ""}$${st.pnlTodayUsd.toFixed(3)}. Calls bought: ${bought.n} ($${(bought.usd / 1e6).toFixed(2)}); right ${by.right ?? 0}, wrong ${by.wrong ?? 0}, open ${by.open ?? 0}. ` +
          `Limits: $${st.risk.maxTradeUsd} per trade, one trade per ${Math.round(st.risk.minSecondsBetweenTrades / 60)} min, stop-loss ${(st.risk.stopLossBps / 100).toFixed(1)}%, assets ${st.risk.assets.join("/")}${st.paused ? ". PAUSED." : "."}`
        : `Calls bought: ${bought.n}. No vault configured.`;
      break;
    }
    case "sellers": {
      const rows = await Promise.all(
        (["gap", "drift", "fade", "loud"] as const).map(async (k) => ({ k, rec: await trader.record(k) })),
      );
      data = rows;
      reply = rows
        .map(({ k, rec }) => {
          const d = rec.right + rec.wrong;
          return `${k}: ${rec.right}/${d} right${d ? ` (${Math.round((rec.right / d) * 100)}%)` : ""}, ${rec.refunded} refunded via HSP, ${rec.slashed} slashed`;
        })
        .join(" · ");
      break;
    }
    case "explain": {
      const q = intent.signalId
        ? ctx.db.prepare("SELECT * FROM decisions WHERE signal_id = ? ORDER BY id DESC LIMIT 1").get(intent.signalId)
        : ctx.db.prepare("SELECT * FROM decisions ORDER BY id DESC LIMIT 1").get();
      const d = q as { signal_id: number; action: string; checks: string; note: string } | undefined;
      if (!d) reply = "No decision recorded yet.";
      else {
        const checks = JSON.parse(d.checks) as { id: string; ok: boolean; detail: string }[];
        data = { signalId: d.signal_id, action: d.action, checks };
        reply = `Call #${d.signal_id}: ${d.action.toUpperCase()}. ${d.note} ${checks.map((c) => `${c.ok ? "✓" : "✗"} ${c.id}: ${c.detail}`).join("; ")}`;
      }
      break;
    }
    case "set_risk": {
      if (!vault) {
        reply = "No vault configured.";
        break;
      }
      if (meta.canWrite && !meta.canWrite()) {
        reply = "Risk changes are on-chain transactions, so each visitor gets a few per hour. Try again later, or ask about positions and sellers meanwhile.";
        break;
      }
      const preset = intent.appetite ? APPETITE[intent.appetite] : undefined;
      const patch: RiskPatch = { ...(preset ?? {}) };
      if (intent.maxTradeUsd !== undefined) patch.maxTradeUsd = intent.maxTradeUsd;
      if (intent.minutesBetweenTrades !== undefined) patch.minSecondsBetweenTrades = Math.round(intent.minutesBetweenTrades * 60);
      if (intent.stopLossPct !== undefined) patch.stopLossBps = Math.round(intent.stopLossPct * 100);
      if (intent.assets?.length) patch.assets = intent.assets.filter((a) => MARKETS.some((m) => m.symbol === a));
      if (preset) ctx.cfg.trader_policy.minEdge = preset.minEdge;
      if (patch.maxTradeUsd !== undefined) ctx.cfg.trader_policy.tradeUsd = Math.min(patch.maxTradeUsd, ctx.cfg.trader_policy.tradeUsd > 0 ? patch.maxTradeUsd : 0.4);
      const r = await vault.setRisk(patch);
      data = r;
      logEvent(ctx.db, "risk-set", null, { patch, tx: r.tx, by: meta.ip === "?" ? "owner" : "chat" });
      reply = r.clamped.length
        ? `Updated on chain (${r.tx}). Clamped to the vault's hard caps: ${r.clamped.join(", ")}.`
        : `Updated on chain (${r.tx}): ${Object.entries(patch).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join("/") : v}`).join(", ")}.`;
      break;
    }
    case "pause":
    case "resume": {
      if (!vault) {
        reply = "No vault configured.";
        break;
      }
      if (meta.canWrite && !meta.canWrite()) {
        reply = "Pausing and resuming are on-chain transactions, so each visitor gets a few per hour. Try again later.";
        break;
      }
      const tx = await vault.setPaused(intent.intent === "pause");
      logEvent(ctx.db, intent.intent, null, { tx });
      reply = intent.intent === "pause" ? `Kill switch on (${tx}). Buys are blocked; anyone can still trigger stop-losses.` : `Trading resumed (${tx}).`;
      break;
    }
    default:
      reply =
        'Ask me "how are my positions?", "who is the best seller?", "why did you buy #12?", "go low risk", "max $0.3 per trade", "trade at most every 30 min", "only HSK", "stop-loss 2%", or "pause".';
  }
  return { reply, intent, parsedBy: by, data };
}
