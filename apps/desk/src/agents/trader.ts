import { clock } from "../lib/clock.ts";
import { randomUUID } from "node:crypto";
import { getAddress, type Address, type Hex, type PrivateKeyAccount } from "viem";
import { Message, TaskState, type Task } from "@a2a-js/sdk";
import { ClientFactory } from "@a2a-js/sdk/client";
import { openOrder, payOrder, isSettled, PaymentRefused, type PayStep } from "@jinjja/hsp";
import { hashCall, fromUsd6, Outcome } from "@jinjja/sdk";
import type { Ctx } from "../context.ts";
import { logEvent, type SaleRow, type SignalRow } from "../lib/db.ts";
import { MARKETS } from "../lib/markets.ts";
import { complete } from "../lib/llm.ts";
import { DATA, type RefundRequest, type Terms } from "./seller.ts";
import { EXTENSIONS, findData } from "./a2a.ts";

const EXT = { serviceParameters: { "A2A-Extensions": EXTENSIONS.jinjja } };

export interface Check {
  id: string;
  ok: boolean;
  detail: string;
}

export interface Decision {
  signalId: number;
  action: "buy" | "skip";
  checks: Check[];
  note: string;
}

export interface SellerRecord {
  calls: number;
  right: number;
  wrong: number;
  slashed: number;
  refunded: number;
}

const SALE_MARGIN_SEC = 150;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function asTask(r: unknown): Task | undefined {
  const x = r as { $case?: string; value?: unknown } & Task;
  if (x && "$case" in x && x.$case === "task") return x.value as Task;
  if (x && "status" in x) return x as Task;
  return undefined;
}

export class TraderAgent {
  constructor(
    readonly ctx: Ctx,
    readonly account: PrivateKeyAccount,
  ) {}

  /** Address that pays through HSP and receives HSP refunds (same key on the payment network). */
  get payer(): Address {
    return this.account.address;
  }

  spentTodayUsd(): number {
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    const r = this.ctx.db
      .prepare("SELECT COALESCE(SUM(amount_usd6), 0) AS s FROM sales WHERE payer = ? AND created_at >= ? AND status IN ('payment-safe','payment-finalized','ordered','paying')")
      .get(this.payer, start.getTime()) as { s: number };
    return r.s / 1e6;
  }

  /** The owner's standing policy, checked before any payment. Every check is reported, pass or fail. */
  async evaluate(s: SignalRow, opts: { visitor?: boolean } = {}): Promise<Decision> {
    const p = this.ctx.cfg.trader_policy;
    const now = clock.now();
    const price = fromUsd6(BigInt(s.price_usd6));
    const rec = await this.record(s.seller);
    const edge = this.edge(s.seller);
    const already = this.ctx.db.prepare("SELECT 1 FROM sales WHERE signal_id = ? AND payer = ?").get(s.id, this.payer);
    const checks: Check[] = [
      { id: "window", ok: now <= s.sale_end - SALE_MARGIN_SEC && s.outcome === Outcome.Open, detail: `${Math.max(0, s.sale_end - now)} s left in the sale window` },
      { id: "once", ok: !already, detail: already ? "already bought this call" : "not bought yet" },
      { id: "price", ok: price <= p.maxPriceUsd, detail: `$${price.toFixed(2)} vs max $${p.maxPriceUsd.toFixed(2)}` },
      { id: "budget", ok: opts.visitor || this.spentTodayUsd() + price <= p.dailyBudgetUsd, detail: `spent $${this.spentTodayUsd().toFixed(2)} of $${p.dailyBudgetUsd.toFixed(2)} today` },
      {
        id: "record",
        ok: edge.judged < p.minRecordCalls ? price <= 0.2 : edge.hit - edge.coin >= p.minEdge,
        detail:
          edge.judged < p.minRecordCalls
            ? `new seller (${edge.judged} judged calls): probation price cap $0.20`
            : `${(edge.hit * 100).toFixed(0)}% right vs ${(edge.coin * 100).toFixed(0)}% for a coin flip on the same windows (${edge.judged} calls)`,
      },
      { id: "honours-refunds", ok: rec.slashed < 2, detail: `${rec.refunded} refunded through HSP, ${rec.slashed} slashed` },
      { id: "bond", ok: true, detail: "refund is backed: the book locked 125% of every sale at seal time" },
    ];
    // A visitor is the human approving: only the window and one-copy rules are hard; the rest are shown as warnings.
    const hard = opts.visitor ? checks.filter((c) => c.id === "window" || c.id === "once") : checks;
    const ok = hard.every((c) => c.ok);
    let note = ok ? "All policy checks pass." : `Skipped: ${checks.filter((c) => !c.ok).map((c) => c.id).join(", ")}.`;
    if (!opts.visitor) {
      const r = await complete(
        [
          { role: "system", content: "You are a cautious trading agent explaining in one sentence why you buy or skip a paid trading call. Only use the facts given." },
          { role: "user", content: `Seller ${s.seller}, market ${MARKETS[s.market_id]!.pair}, price $${price}, decision ${ok ? "BUY" : "SKIP"}. Checks: ${checks.map((c) => `${c.id}=${c.ok ? "ok" : "fail"} (${c.detail})`).join("; ")}` },
        ],
        { maxTokens: 70, temperature: 0.3 },
      );
      if (r?.text) note = r.text.split("\n")[0]!;
    }
    const d: Decision = { signalId: s.id, action: ok ? "buy" : "skip", checks, note };
    this.ctx.db.prepare("INSERT INTO decisions (signal_id, action, checks, note, at) VALUES (?, ?, ?, ?, ?)").run(s.id, d.action, JSON.stringify(checks), note, Date.now());
    logEvent(this.ctx.db, "decision", s.id, d);
    return d;
  }

  /**
   * Hit rate vs a coin flip on the same windows, from judged calls (start/end ticks and thresholds the
   * book wrote on chain). A coin flip is right with p = 1/2·[move ≥ t] + 1/2·[−move ≥ t].
   */
  edge(sellerKey: string): { judged: number; hit: number; coin: number } {
    const rows = this.ctx.db
      .prepare("SELECT outcome, start_tick, end_tick, threshold_bps FROM signals WHERE seller = ? AND outcome IN (1, 2) AND start_tick IS NOT NULL")
      .all(sellerKey) as { outcome: number; start_tick: number; end_tick: number; threshold_bps: number }[];
    if (!rows.length) return { judged: 0, hit: 0, coin: 0 };
    const hit = rows.filter((r) => r.outcome === 1).length / rows.length;
    const coin = rows.reduce((acc, r) => acc + (r.end_tick - r.start_tick >= r.threshold_bps ? 0.5 : 0) + (r.start_tick - r.end_tick >= r.threshold_bps ? 0.5 : 0), 0) / rows.length;
    return { judged: rows.length, hit, coin };
  }

  /** On-chain record of a seller, read from the book (not from our own database). */
  async record(sellerKey: string): Promise<SellerRecord> {
    const op = this.ctx.cfg.sellers[sellerKey as keyof typeof this.ctx.cfg.sellers];
    if (!op) return { calls: 0, right: 0, wrong: 0, slashed: 0, refunded: 0 };
    return this.ctx.book.sellerStats(op.address);
  }

  private async client(seller: string) {
    return new ClientFactory().createFromUrl(`${this.ctx.cfg.publicUrl}/a2a/${seller}/`);
  }

  /**
   * Buy one call over A2A, pay through HSP, check the reveal against the seal.
   * `approve` is the human (or policy) confirmation the HSP guide asks for before signing and submitting.
   */
  async buy(
    s: SignalRow,
    opts: { buyer?: Address; approve?: (stage: "sign" | "submit") => boolean | Promise<boolean>; onStep?: (st: PayStep | { kind: string; [k: string]: unknown }) => void } = {},
  ): Promise<{ terms: Terms; direction: 1 | -1; hspTx?: Hex; saleId: number }> {
    const client = await this.client(s.seller);
    const buyer = opts.buyer ?? this.account.address;
    const first = asTask(
      await client.sendMessage({
        tenant: "",
        metadata: {},
        configuration: undefined,
        message: Message.fromJSON({ messageId: randomUUID(), role: "ROLE_USER", parts: [{ data: { [DATA.buy]: { signalId: s.id, buyer, payer: this.payer } } }] }),
      } as never, EXT as never),
    );
    if (!first || first.status?.state !== TaskState.TASK_STATE_INPUT_REQUIRED) throw new Error(`seller did not quote (${String(first?.status?.state)})`);
    const terms = findData<Terms>(first.artifacts.flatMap((a) => a.parts as unknown[]), DATA.terms);
    if (!terms) throw new Error("seller returned no terms");
    opts.onStep?.({ kind: "terms", terms });

    // The receiving agent's terms must match what is sealed on chain before any money moves.
    const onchain = await this.ctx.book.signal(s.id);
    const op = this.ctx.cfg.sellers[s.seller as keyof typeof this.ctx.cfg.sellers];
    const payout = await this.ctx.book.payoutOf(op.address);
    if (getAddress(terms.payTo) !== getAddress(payout)) throw new PaymentRefused(`terms pay ${terms.payTo}, the seller's registered payout is ${payout}`);
    if (terms.commitHash.toLowerCase() !== onchain.commitHash.toLowerCase()) throw new PaymentRefused("terms reference a different seal");
    if (Math.round(terms.priceUsd * 1e6) !== Number(onchain.price)) throw new PaymentRefused(`terms price $${terms.priceUsd} differs from the sealed price`);

    const token = await this.ctx.token();
    const priceRaw = BigInt(Math.round(terms.priceUsd * 10 ** token.decimals));
    const res = await payOrder(this.ctx.hsp("trader"), {
      flowId: terms.flowId,
      paymentRequestId: terms.paymentRequestId,
      account: this.account,
      expect: { payTo: getAddress(terms.payTo), token, maxRaw: (priceRaw * 102n) / 100n + 5_000n, minRaw: priceRaw },
      approve: opts.approve ? (stage) => opts.approve!(stage) : () => true,
      onStep: (st) => opts.onStep?.(st),
      pollMs: 4000,
      timeoutMs: 240_000,
    });
    if (!isSettled(res.state)) throw new Error(`HSP payment ${res.state.status}`);

    const second = asTask(
      await client.sendMessage({
        tenant: "",
        metadata: {},
        configuration: undefined,
        message: Message.fromJSON({ messageId: randomUUID(), role: "ROLE_USER", taskId: first.id, contextId: first.contextId, parts: [{ data: { [DATA.paid]: { flowId: terms.flowId } } }] }),
      } as never, EXT as never),
    );
    const reveal = second ? findData<{ direction: 1 | -1; salt: Hex }>(second.artifacts.flatMap((a) => a.parts as unknown[]), DATA.reveal) : undefined;
    if (!reveal) throw new Error(`no reveal after payment (${String(second?.status?.state)})`);
    const expect = hashCall({ chainId: this.ctx.cfg.deployment.chainId, book: this.ctx.cfg.deployment.book, operator: op.address, marketId: s.market_id, direction: reveal.direction, salt: reveal.salt });
    const sealed = expect.toLowerCase() === s.commit_hash.toLowerCase();
    logEvent(this.ctx.db, "reveal-checked", s.id, { sealed, direction: reveal.direction });
    opts.onStep?.({ kind: "reveal", direction: reveal.direction, sealed });
    if (!sealed) throw new Error("reveal does not match the seal: the seller changed its call");
    const sale = this.ctx.db.prepare("SELECT id FROM sales WHERE flow_id = ?").get(terms.flowId) as { id: number };
    return { terms, direction: reveal.direction, hspTx: res.state.txHash, saleId: sale.id };
  }

  /** Act on a bought call inside the vault's on-chain limits. Spot only: a down call sells what we hold. */
  async act(s: SignalRow, direction: 1 | -1, usd = this.ctx.cfg.trader_policy.tradeUsd): Promise<{ tx?: Hex; status: string; reason: string }> {
    if (!this.ctx.vault) return { status: "skipped", reason: "no vault configured" };
    const m = MARKETS[s.market_id]!;
    let r: { tx?: Hex; status: string; reason: string };
    try {
      // The vault's own limit is the authority (the owner may have changed it in chat since boot).
      const live = await this.ctx.vault.state().catch(() => null);
      if (live) usd = Math.min(usd, live.risk.maxTradeUsd);
      if (live && !live.risk.assets.includes(m.symbol)) {
        r = { status: "skipped", reason: `${m.symbol} is not in the vault's allowed assets (${live.risk.assets.join("/")})` };
        this.ctx.db.prepare("INSERT INTO trades (signal_id, market_id, side, amount_in, tx, status, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(s.id, s.market_id, direction === 1 ? "buy" : "sell", String(usd), null, r.status, r.reason, Date.now());
        logEvent(this.ctx.db, "trade", s.id, r);
        return r;
      }
      if (direction === 1) {
        const tx = await this.ctx.vault.buy(this.account, m, usd, s.id);
        r = { tx, status: "filled", reason: `up call: bought $${usd.toFixed(2)} of ${m.symbol}` };
      } else {
        const held = await this.ctx.vault.positionOf(m);
        if (held === 0n) r = { status: "skipped", reason: `down call on ${m.symbol}: nothing held to sell (spot vault, no shorting)` };
        else {
          const tx = await this.ctx.vault.sell(this.account, m, held / 2n, s.id);
          r = { tx, status: "filled", reason: `down call: sold half of the ${m.symbol} position` };
        }
      }
    } catch (e) {
      r = { status: "refused", reason: `vault refused: ${(e as Error).message.slice(0, 200)}` };
    }
    this.ctx.db.prepare("INSERT INTO trades (signal_id, market_id, side, amount_in, tx, status, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(s.id, s.market_id, direction === 1 ? "buy" : "sell", String(usd), r.tx ?? null, r.status, r.reason, Date.now());
    logEvent(this.ctx.db, "trade", s.id, r);
    return r;
  }

  /** For every wrong call we paid for: open a refund order (we are the receiving agent now) and ask the seller over A2A. */
  async claimRefunds(): Promise<void> {
    const rows = this.ctx.db
      .prepare(
        `SELECT x.* FROM sales x JOIN signals s ON s.id = x.signal_id WHERE s.outcome = 2 AND x.payer = ? AND x.record_tx IS NOT NULL
           AND x.refund_flow_id IS NULL AND x.refund_refused = 0 AND x.slash_tx IS NULL`,
      )
      .all(this.payer) as unknown as SaleRow[];
    for (const sale of rows) {
      const s = this.ctx.db.prepare("SELECT * FROM signals WHERE id = ?").get(sale.signal_id) as unknown as SignalRow;
      const token = await this.ctx.token();
      const order = await openOrder(this.ctx.hsp("trader"), {
        id: `jinjja-refund-${sale.id}-${randomUUID().slice(0, 6)}`,
        payTo: this.payer,
        amountUsd: fromUsd6(BigInt(sale.amount_usd6)).toFixed(6),
        label: `Refund for wrong call #${s.id}`,
        token,
        ttlSeconds: 1500,
      });
      this.ctx.db.prepare("UPDATE sales SET refund_flow_id = ?, refund_request_id = ?, refund_status = 'requested' WHERE id = ?").run(order.flowId, order.paymentRequestId, sale.id);
      logEvent(this.ctx.db, "refund-requested", s.id, { saleId: sale.id, flowId: order.flowId, seller: s.seller });
      const req: RefundRequest = { signalId: s.id, saleId: sale.id, flowId: order.flowId, paymentRequestId: order.paymentRequestId, payTo: this.payer, amountUsd: fromUsd6(BigInt(sale.amount_usd6)) };
      try {
        const client = await this.client(s.seller);
        await client.sendMessage({
          tenant: "",
          metadata: {},
          configuration: undefined,
          message: Message.fromJSON({ messageId: randomUUID(), role: "ROLE_USER", parts: [{ data: { [DATA.refund]: req } }] }),
        } as never, EXT as never);
      } catch (e) {
        logEvent(this.ctx.db, "refund-failed", s.id, { saleId: sale.id, reason: (e as Error).message });
      }
      await sleep(500);
    }
  }
}
