import { clock } from "./lib/clock.ts";
import { Outcome } from "@jinjja/sdk";
import type { Hex } from "viem";
import type { Ctx } from "./context.ts";
import { logEvent, type SaleRow, type SignalRow } from "./lib/db.ts";
import { refundReceiptOf, saleReceiptOf } from "./agents/attestor.ts";
import type { SellerAgent } from "./agents/seller.ts";
import type { TraderAgent } from "./agents/trader.ts";

const now = () => clock.now();

/**
 * Moves every call through its life on HSK Chain: anchor the start price at sale end, record
 * attested sales, resolve at the horizon, record HSP refunds, and slash what was not refunded.
 * Everything here is permissionless on chain; the keeper just pays the gas so nobody has to wait.
 */
export class Keeper {
  private timers: NodeJS.Timeout[] = [];
  private busy = new Set<string>();
  /** Slashes wait this long past the refund deadline so a visitor can fire them from the site. */
  slashGraceSec = Number(process.env.SLASH_GRACE_SEC ?? 900);

  constructor(
    private ctx: Ctx,
    private sellers: SellerAgent[],
    private trader: TraderAgent,
  ) {}

  private async once(name: string, fn: () => Promise<void>) {
    if (this.busy.has(name)) return;
    this.busy.add(name);
    try {
      await fn();
    } catch (e) {
      logEvent(this.ctx.db, "keeper-error", name, { error: (e as Error).message.slice(0, 300) });
    } finally {
      this.busy.delete(name);
    }
  }

  start() {
    const { loops } = this.ctx.cfg;
    const every = (ms: number, name: string, fn: () => Promise<void>) => {
      void this.once(name, fn);
      this.timers.push(setInterval(() => void this.once(name, fn), ms));
    };
    if (loops.sellers) every(Number(process.env.SELLER_TICK_MS ?? 120_000), "sellers", () => this.sellerPass());
    if (loops.keeper) every(20_000, "chain", () => this.chainPass());
    if (loops.trader) every(Number(process.env.TRADER_TICK_MS ?? 45_000), "trader", () => this.traderPass());
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  async sellerPass() {
    const cap = Number(process.env.SELLER_MAX_PER_DAY ?? 8);
    const dayStart = Math.floor(new Date().setUTCHours(0, 0, 0, 0) / 1000);
    for (const s of this.sellers) {
      await s.revealDue().catch((e) => logEvent(this.ctx.db, "keeper-error", `reveal:${s.key}`, { error: (e as Error).message }));
      const today = (this.ctx.db.prepare("SELECT COUNT(*) AS n FROM signals WHERE seller = ? AND committed_at >= ?").get(s.key, dayStart) as { n: number }).n;
      if (today >= cap) continue;
      await s.tick().catch((e) => logEvent(this.ctx.db, "keeper-error", `seal:${s.key}`, { error: (e as Error).message.slice(0, 300) }));
    }
  }

  async traderPass() {
    const t = now();
    // Visitors get the first half of every sale window; calls a visitor asked for are theirs alone.
    const open = this.ctx.db
      .prepare(
        `SELECT * FROM signals WHERE outcome = 0 AND sale_end > ? AND (reserved_until IS NULL OR reserved_until < ?)
           AND ? >= committed_at + (sale_end - committed_at) / 2 AND id NOT IN (SELECT signal_id FROM decisions)`,
      )
      .all(t + 160, t, t) as unknown as SignalRow[];
    for (const s of open) {
      const d = await this.trader.evaluate(s);
      if (d.action !== "buy") continue;
      try {
        const r = await this.trader.buy(s);
        logEvent(this.ctx.db, "bought", s.id, { seller: s.seller, hspTx: r.hspTx, direction: r.direction });
        await this.trader.act(s, r.direction);
      } catch (e) {
        logEvent(this.ctx.db, "buy-failed", s.id, { error: (e as Error).message.slice(0, 300) });
      }
    }
    await this.trader.claimRefunds();
  }

  async chainPass() {
    const k = this.ctx.cfg.keeper;
    const book = this.ctx.book;
    const t = now();

    // 1. Record every attested sale (must land while the signal is still open).
    const unrecorded = this.ctx.db.prepare("SELECT * FROM sales WHERE receipt_sig IS NOT NULL AND record_tx IS NULL").all() as unknown as SaleRow[];
    for (const sale of unrecorded) {
      const r = await saleReceiptOf(this.ctx, sale);
      const res = await book.recordSale(k, r, sale.receipt_sig as Hex);
      this.ctx.db.prepare("UPDATE sales SET record_tx = ?, sale_index = ? WHERE id = ?").run(res.tx, res.saleIndex, sale.id);
      logEvent(this.ctx.db, "sale-recorded", sale.signal_id, { saleId: sale.id, saleIndex: res.saleIndex, tx: res.tx });
    }

    // 2. Anchor the start price right after the sale window closes.
    const toAnchor = this.ctx.db.prepare("SELECT * FROM signals WHERE outcome = 0 AND sale_end <= ? AND id NOT IN (SELECT CAST(ref AS INTEGER) FROM events WHERE kind = 'anchored')").all(t - 5) as unknown as SignalRow[];
    for (const s of toAnchor) {
      const on = await book.signal(s.id);
      if (on.anchored) {
        logEvent(this.ctx.db, "anchored", s.id, { startTick: on.startTick, tx: null });
        continue;
      }
      const tx = await this.retryEarly(() => book.anchorStart(k, s.id));
      const after = await book.signal(s.id);
      logEvent(this.ctx.db, "anchored", s.id, { startTick: after.startTick, tx });
    }

    // 3. Resolve at the horizon, judged by the pool's own TWAP.
    const due = this.ctx.db.prepare("SELECT * FROM signals WHERE outcome = 0 AND resolve_at <= ?").all(t - 3) as unknown as SignalRow[];
    for (const s of due) await this.resolve(s.id);

    // 4. Record HSP refunds.
    const refunds = this.ctx.db.prepare("SELECT * FROM sales WHERE refund_sig IS NOT NULL AND refund_record_tx IS NULL AND slash_tx IS NULL").all() as unknown as SaleRow[];
    for (const sale of refunds) {
      const tx = await book.recordRefund(k, refundReceiptOf(sale), sale.refund_sig as Hex);
      this.ctx.db.prepare("UPDATE sales SET refund_record_tx = ? WHERE id = ?").run(tx, sale.id);
      logEvent(this.ctx.db, "refund-recorded", sale.signal_id, { saleId: sale.id, tx });
    }

    // 5. Slash unrefunded wrong calls once the deadline (plus a grace for visitors) has passed.
    const owed = this.ctx.db
      .prepare(
        `SELECT x.* FROM sales x JOIN signals s ON s.id = x.signal_id WHERE s.outcome = 2 AND x.record_tx IS NOT NULL
           AND x.refund_record_tx IS NULL AND x.slash_tx IS NULL`,
      )
      .all() as unknown as SaleRow[];
    for (const sale of owed) {
      const on = await book.signal(sale.signal_id);
      if (t < on.refundDeadline + this.slashGraceSec) continue;
      await this.slash(sale.signal_id, sale.sale_index ?? 0, "keeper");
    }
  }

  async resolve(signalId: number, by = "keeper") {
    const on = await this.ctx.book.signal(signalId);
    if (on.outcome !== Outcome.Open) {
      this.ctx.db.prepare("UPDATE signals SET outcome = ?, start_tick = ?, end_tick = ? WHERE id = ?").run(on.outcome, on.startTick, on.endTick, signalId);
      return { outcome: on.outcome, tx: null };
    }
    const r = await this.retryEarly(() => this.ctx.book.resolve(this.ctx.cfg.keeper, signalId));
    this.ctx.db
      .prepare("UPDATE signals SET outcome = ?, start_tick = ?, end_tick = ?, resolve_tx = ?, refund_deadline = ? WHERE id = ?")
      .run(r.outcome, r.startTick, r.endTick, r.tx, r.refundDeadline || null, signalId);
    const label = ["open", "right", "wrong", "void"][r.outcome];
    logEvent(this.ctx.db, "resolved", signalId, { outcome: label, startTick: r.startTick, endTick: r.endTick, moveBps: r.endTick - r.startTick, tx: r.tx, by });
    return r;
  }

  /** A call made right at a deadline can be simulated against the previous block: wait one block and retry. */
  private async retryEarly<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (!/TooEarly/.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, 4000));
      return fn();
    }
  }

  async slash(signalId: number, saleIndex: number, by: string) {
    const tx = await this.ctx.book.slash(this.ctx.cfg.keeper, signalId, saleIndex);
    this.ctx.db.prepare("UPDATE sales SET slash_tx = ? WHERE signal_id = ? AND sale_index = ?").run(tx, signalId, saleIndex);
    logEvent(this.ctx.db, "slashed", signalId, { saleIndex, tx, by });
    return tx;
  }
}
