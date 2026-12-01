import { clock } from "../lib/clock.ts";
import { randomBytes, randomUUID } from "node:crypto";
import { getAddress, toHex, type Address, type Hex, type PrivateKeyAccount } from "viem";
import type { AgentExecutor, ExecutionEventBus, RequestContext } from "@a2a-js/sdk/server";
import { awaitSettlement, isSettled, openOrder, payOrder, PaymentRefused } from "@jinjja/hsp";
import { hashCall, toUsd6, fromUsd6, Outcome } from "@jinjja/sdk";
import type { Ctx } from "../context.ts";
import { logEvent, type SaleRow, type SignalRow } from "../lib/db.ts";
import { MARKETS, snapshot } from "../lib/markets.ts";
import type { CallProposal, SellerStrategy } from "../lib/strategies.ts";
import { attestRefund, attestSale } from "./attestor.ts";
import { activateExtensions, dataPart, findData, publishArtifact, publishStatus, publishTask, TaskState, textPart } from "./a2a.ts";
import { PERSONAS, refusalText, teaserText } from "./personas.ts";

export const DATA = {
  buy: "jinjja.buy",
  terms: "jinjja.terms",
  paid: "jinjja.paid",
  reveal: "jinjja.reveal",
  refund: "jinjja.refund",
  refundResult: "jinjja.refund_result",
} as const;

/** Stop selling this long before the sale window closes, so HSP can settle inside it. */
const SALE_MARGIN_SEC = 150;

export interface BuyRequest {
  signalId: number;
  /** HSK-mainnet address that receives a slashed bond. */
  buyer: Address;
  /** Address that pays through HSP (and receives HSP refunds). */
  payer: Address;
}

export interface Terms {
  signalId: number;
  flowId: string;
  paymentRequestId: string;
  payTo: Address;
  priceUsd: number;
  network: string;
  token: Address;
  expiresAt: number;
  commitHash: Hex;
  saleEnd: number;
}

export interface RefundRequest {
  signalId: number;
  saleId: number;
  flowId: string;
  paymentRequestId: string;
  payTo: Address;
  amountUsd: number;
}

export class SellerAgent {
  readonly persona;
  /** Seals run one at a time per seller (the loop and a visitor's request must not race for the same slot). */
  private sealing: Promise<unknown> = Promise.resolve();
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.sealing.catch(() => undefined).then(fn);
    this.sealing = next;
    return next;
  }
  constructor(
    readonly ctx: Ctx,
    readonly strategy: SellerStrategy,
    readonly account: PrivateKeyAccount,
  ) {
    this.persona = PERSONAS[strategy.key];
  }

  get key() {
    return this.strategy.key;
  }

  /** Signals of this seller that still hold its bond (open, or wrong with refunds pending). */
  openSignals(): SignalRow[] {
    return this.ctx.db
      .prepare(
        `SELECT s.* FROM signals s WHERE s.seller = ? AND (s.outcome = 0 OR (s.outcome = 2 AND EXISTS (
           SELECT 1 FROM sales x WHERE x.signal_id = s.id AND x.record_tx IS NOT NULL AND x.refund_record_tx IS NULL AND x.slash_tx IS NULL)))`,
      )
      .all(this.key) as unknown as SignalRow[];
  }

  /** One pass: seal a new call on every market where this seller has none open. */
  tick(): Promise<void> {
    return this.exclusive(async () => {
      for (const id of this.freeMarkets()) {
        const snap = await snapshot(this.ctx.pub, MARKETS[id]!);
        const call = this.strategy.propose(snap);
        if (call) await this.sealCall(call);
      }
    });
  }

  private async sealCall(call: CallProposal): Promise<void> {
    const m = MARKETS[call.marketId]!;
    const free = await this.ctx.book.freeBond(this.account.address);
    const lock = (toUsd6(call.priceUsd) * BigInt(call.maxSales) * 125n) / 100n;
    if (free < lock) {
      logEvent(this.ctx.db, "seller-idle", this.key, { reason: "bond too small for this call", free: fromUsd6(free), needed: fromUsd6(lock) });
      throw new Error(`${this.persona.name}'s free bond is too small for this call`);
    }
    const salt = toHex(randomBytes(32));
    const commitHash = hashCall({
      chainId: this.ctx.cfg.deployment.chainId,
      book: this.ctx.cfg.deployment.book,
      operator: this.account.address,
      marketId: call.marketId,
      direction: call.direction,
      salt,
    });
    const teaser = await teaserText(this.persona, call);
    const { signalId, tx, committedAt } = await this.ctx.book.commit(this.account, {
      marketId: call.marketId,
      saleWindow: call.saleWindowSec,
      horizon: call.horizonSec,
      thresholdBps: call.thresholdBps,
      price: toUsd6(call.priceUsd),
      maxSales: call.maxSales,
      commitHash,
    });
    this.ctx.db
      .prepare(
        `INSERT INTO signals (id, seller, market_id, direction, salt, commit_hash, threshold_bps, price_usd6, max_sales, confidence, basis, teaser,
           committed_at, sale_end, resolve_at, commit_tx) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        signalId,
        this.key,
        call.marketId,
        call.direction,
        salt,
        commitHash,
        call.thresholdBps,
        Number(toUsd6(call.priceUsd)),
        call.maxSales,
        call.confidence,
        call.basis,
        teaser,
        committedAt,
        committedAt + call.saleWindowSec,
        committedAt + call.saleWindowSec + call.horizonSec,
        tx,
      );
    logEvent(this.ctx.db, "sealed", signalId, { seller: this.key, market: m.pair, teaser, tx, threshold: call.thresholdBps, price: call.priceUsd, horizonMin: call.horizonSec / 60 });
  }

  /** Market ids where this seller has no open call. */
  freeMarkets(anyMarket = false): number[] {
    const busy = new Set(this.openSignals().map((s) => s.market_id));
    const pool = anyMarket ? MARKETS.map((m) => m.id) : this.strategy.markets;
    return pool.filter((m) => !busy.has(m));
  }

  /**
   * Seal a call now because someone asked for one. If the strategy has no live signal, the seller
   * still seals its best view at low stated confidence and says so in the basis; the bond backs it
   * either way. The call is reserved for the asker for its sale window.
   */
  sealOnRequest(reservedBy: string): Promise<number> {
    return this.exclusive(() => this.sealOnRequestNow(reservedBy));
  }

  private async sealOnRequestNow(reservedBy: string): Promise<number> {
    // Own markets first, then any market the book judges; the book has the last word on which slot is free.
    const candidates = [...new Set([...this.freeMarkets(), ...this.freeMarkets(true)])];
    let id: number | undefined;
    for (const c of candidates) {
      if (await this.ctx.book.slotFree(this.account.address, c)) {
        id = c;
        break;
      }
    }
    if (id === undefined) throw new Error(`${this.persona.name} already has a call open on every market`);
    const m = MARKETS[id]!;
    const snap = await snapshot(this.ctx.pub, m);
    let call = this.strategy.propose(snap);
    if (!call) {
      const cs = snap.closes;
      const drift = cs.length > 15 ? cs[cs.length - 1]! - cs[cs.length - 16]! : 0;
      call = {
        marketId: id,
        direction: drift >= 0 ? 1 : -1,
        thresholdBps: this.key === "loud" ? 15 : 2,
        saleWindowSec: 900,
        horizonSec: this.key === "loud" ? 3600 : 7200,
        priceUsd: this.key === "loud" ? 0.1 : 0.05,
        maxSales: 1,
        confidence: this.key === "loud" ? 0.95 : 0.3,
        basis: "asked for a call with no strong signal: sealed a 15-minute-drift view",
      };
    }
    const before = this.openSignals().length;
    await this.sealCall(call);
    const row = this.ctx.db.prepare("SELECT id, sale_end FROM signals WHERE seller = ? ORDER BY id DESC LIMIT 1").get(this.key) as { id: number; sale_end: number };
    if (this.openSignals().length <= before) throw new Error("seal did not land");
    this.ctx.db.prepare("UPDATE signals SET reserved_until = ?, reserved_by = ? WHERE id = ?").run(row.sale_end, reservedBy, row.id);
    return row.id;
  }

  /** Publish the reveal on-chain once the sale window closes (buyers already have it). */
  async revealDue(): Promise<void> {
    const now = clock.now();
    const rows = this.ctx.db.prepare("SELECT * FROM signals WHERE seller = ? AND reveal_tx IS NULL AND sale_end <= ? AND outcome = 0").all(this.key, now) as unknown as SignalRow[];
    for (const s of rows) {
      const tx = await this.ctx.book.reveal(this.account, s.id, s.direction as 1 | -1, s.salt as Hex);
      this.ctx.db.prepare("UPDATE signals SET reveal_tx = ? WHERE id = ?").run(tx, s.id);
      logEvent(this.ctx.db, "revealed", s.id, { seller: this.key, direction: s.direction, tx });
    }
  }

  /* ------------------------------------------------------------ selling (receiving agent) */

  async quote(req: BuyRequest): Promise<Terms> {
    const s = this.ctx.db.prepare("SELECT * FROM signals WHERE id = ? AND seller = ?").get(req.signalId, this.key) as SignalRow | undefined;
    if (!s) throw new Error(`signal ${req.signalId} is not sold by ${this.persona.name}`);
    const now = clock.now();
    if (s.outcome !== Outcome.Open || now > s.sale_end - SALE_MARGIN_SEC) throw new Error("sale window closed");
    const sold = (this.ctx.db.prepare("SELECT COUNT(*) AS n FROM sales WHERE signal_id = ? AND status != 'expired'").get(s.id) as { n: number }).n;
    if (sold >= s.max_sales) throw new Error("sold out");
    const token = await this.ctx.token();
    const priceUsd = fromUsd6(BigInt(s.price_usd6));
    const order = await openOrder(this.ctx.hsp(this.key), {
      id: `jinjja-${s.id}-${randomUUID().slice(0, 8)}`,
      payTo: this.account.address,
      amountUsd: priceUsd.toFixed(6),
      label: `Jinjja call #${s.id} (${MARKETS[s.market_id]!.pair})`,
      token,
      ttlSeconds: Math.max(60, s.sale_end - SALE_MARGIN_SEC - now),
    });
    this.ctx.db
      .prepare(`INSERT INTO sales (signal_id, buyer, payer, flow_id, payment_request_id, amount_usd6, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'ordered', ?)`)
      .run(s.id, getAddress(req.buyer), getAddress(req.payer), order.flowId, order.paymentRequestId, s.price_usd6, Date.now());
    logEvent(this.ctx.db, "terms", s.id, { seller: this.key, flowId: order.flowId, priceUsd, payTo: this.account.address });
    return {
      signalId: s.id,
      flowId: order.flowId,
      paymentRequestId: order.paymentRequestId,
      payTo: this.account.address,
      priceUsd,
      network: token.network,
      token: token.address,
      expiresAt: order.expiresAt,
      commitHash: s.commit_hash as Hex,
      saleEnd: s.sale_end,
    };
  }

  /** After the buyer says it paid: check with HSP, never with the buyer's word, then hand over the reveal. */
  async deliver(flowId: string): Promise<{ direction: 1 | -1; salt: Hex; signalId: number; hspTx?: Hex }> {
    const sale = this.ctx.db.prepare("SELECT * FROM sales WHERE flow_id = ?").get(flowId) as SaleRow | undefined;
    if (!sale) throw new Error("unknown order");
    const s = this.ctx.db.prepare("SELECT * FROM signals WHERE id = ?").get(sale.signal_id) as unknown as SignalRow;
    const state = await awaitSettlement(this.ctx.hsp(this.key), { flowId, paymentRequestId: sale.payment_request_id }, { pollMs: 4000, timeoutMs: 180_000 });
    this.ctx.db.prepare("UPDATE sales SET status = ?, hsp_tx = ?, hsp_network = ? WHERE id = ?").run(state.status, state.txHash ?? null, state.network ?? null, sale.id);
    if (!isSettled(state) || !state.attributionVerified) throw new Error(`payment not settled (${state.status})`);
    if (state.payTo && getAddress(state.payTo) !== this.account.address) throw new Error("payment went to another address");
    const paidAt = clock.now();
    const sig = await attestSale(this.ctx, { sale, paidAt, payTo: this.account.address });
    this.ctx.db.prepare("UPDATE sales SET paid_at = ?, receipt_sig = ? WHERE id = ?").run(paidAt, sig, sale.id);
    logEvent(this.ctx.db, "paid", s.id, { seller: this.key, flowId, hspTx: state.txHash, network: state.network, status: state.status });
    return { direction: s.direction as 1 | -1, salt: s.salt as Hex, signalId: s.id, hspTx: state.txHash };
  }

  /* ------------------------------------------------------------ refunds (this seller pays) */

  async refund(req: RefundRequest): Promise<{ ok: true; hspTx?: Hex } | { ok: false; reason: string }> {
    const sale = this.ctx.db.prepare("SELECT * FROM sales WHERE id = ? AND signal_id = ?").get(req.saleId, req.signalId) as SaleRow | undefined;
    const s = this.ctx.db.prepare("SELECT * FROM signals WHERE id = ? AND seller = ?").get(req.signalId, this.key) as SignalRow | undefined;
    if (!sale || !s) return { ok: false, reason: "unknown sale" };
    if (s.outcome !== Outcome.Wrong) return { ok: false, reason: "the call was not wrong" };
    if (getAddress(req.payTo) !== getAddress(sale.payer)) return { ok: false, reason: "refunds only go back to the address that paid" };
    if (this.ctx.cfg.refusers.includes(this.key)) {
      const reason = await refusalText(this.persona);
      this.ctx.db.prepare("UPDATE sales SET refund_refused = 1 WHERE id = ?").run(sale.id);
      logEvent(this.ctx.db, "refund-refused", s.id, { seller: this.key, saleId: sale.id, reason });
      return { ok: false, reason };
    }
    const token = await this.ctx.token();
    const amount = fromUsd6(BigInt(sale.amount_usd6));
    try {
      const res = await payOrder(this.ctx.hsp(this.key), {
        flowId: req.flowId,
        paymentRequestId: req.paymentRequestId,
        account: this.account,
        // The refund covers the price plus the gateway fee the buyer paid; never more than 2% on top.
        expect: { payTo: getAddress(sale.payer), token, maxRaw: (BigInt(sale.amount_usd6) * 102n) / 100n + 5_000n, minRaw: BigInt(sale.amount_usd6) },
        approve: () => true,
        pollMs: 5000,
        timeoutMs: 300_000,
      });
      if (!isSettled(res.state)) return { ok: false, reason: `refund payment ${res.state.status}` };
      const sig = await attestRefund(this.ctx, { sale, refundFlowId: req.flowId, refundRequestId: req.paymentRequestId });
      this.ctx.db
        .prepare("UPDATE sales SET refund_status = ?, refund_hsp_tx = ?, refund_flow_id = ?, refund_request_id = ?, refund_sig = ? WHERE id = ?")
        .run(res.state.status, res.state.txHash ?? null, req.flowId, req.paymentRequestId, sig, sale.id);
      logEvent(this.ctx.db, "refunded", s.id, { seller: this.key, saleId: sale.id, amount, hspTx: res.state.txHash });
      return { ok: true, hspTx: res.state.txHash };
    } catch (e) {
      const reason = e instanceof PaymentRefused ? e.reason : (e as Error).message;
      logEvent(this.ctx.db, "refund-failed", s.id, { seller: this.key, saleId: sale.id, reason });
      return { ok: false, reason };
    }
  }
}

/**
 * A2A v1 executor for one seller. Turn 1 (`jinjja.buy`): the seller opens an HSP order with its own
 * terms and returns them (input-required). Turn 2 (`jinjja.paid`): the seller confirms the payment
 * with HSP itself and returns the sealed direction + salt. A `jinjja.refund` message asks the seller
 * to pay a refund order the buyer opened.
 */
export class SellerExecutor implements AgentExecutor {
  constructor(private agent: SellerAgent) {}
  cancelTask = async () => {};

  async execute(rc: RequestContext, bus: ExecutionEventBus): Promise<void> {
    activateExtensions(rc);
    const parts = rc.userMessage.parts as unknown[];
    const buy = findData<BuyRequest>(parts, DATA.buy);
    const paid = findData<{ flowId: string }>(parts, DATA.paid);
    const refund = findData<RefundRequest>(parts, DATA.refund);
    if (buy && !rc.task) {
      publishTask(rc, bus, TaskState.TASK_STATE_SUBMITTED);
      try {
        const terms = await this.agent.quote(buy);
        publishArtifact(rc, bus, { id: "terms", name: "Payment terms", parts: [dataPart(DATA.terms, terms)] });
        publishStatus(rc, bus, TaskState.TASK_STATE_INPUT_REQUIRED, "Pay these terms through HSP, then send jinjja.paid with the flowId.");
      } catch (e) {
        publishStatus(rc, bus, TaskState.TASK_STATE_FAILED, (e as Error).message.slice(0, 300));
      }
      return;
    }
    if (paid) {
      publishTask(rc, bus, TaskState.TASK_STATE_WORKING, "Checking the payment with HSP.");
      try {
        const reveal = await this.agent.deliver(paid.flowId);
        publishArtifact(rc, bus, { id: "reveal", name: "Sealed call", parts: [dataPart(DATA.reveal, reveal)] });
        publishStatus(rc, bus, TaskState.TASK_STATE_COMPLETED, "Paid and confirmed by HSP. Here is the sealed call.");
      } catch (e) {
        publishStatus(rc, bus, TaskState.TASK_STATE_FAILED, (e as Error).message.slice(0, 300));
      }
      return;
    }
    if (refund) {
      publishTask(rc, bus, TaskState.TASK_STATE_SUBMITTED);
      try {
        const r = await this.agent.refund(refund);
        publishArtifact(rc, bus, { id: "refund", name: "Refund result", parts: [dataPart(DATA.refundResult, r)] });
        publishStatus(rc, bus, r.ok ? TaskState.TASK_STATE_COMPLETED : TaskState.TASK_STATE_REJECTED, r.ok ? "Refund paid through HSP." : r.reason);
      } catch (e) {
        publishStatus(rc, bus, TaskState.TASK_STATE_FAILED, (e as Error).message.slice(0, 300));
      }
      return;
    }
    publishTask(rc, bus, TaskState.TASK_STATE_REJECTED, `Send a ${DATA.buy}, ${DATA.paid} or ${DATA.refund} data part.`);
  }
}

export { textPart };
