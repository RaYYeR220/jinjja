import { getAddress, zeroHash, type Hex } from "viem";
import { isSettled, type PaymentState } from "@jinjja/hsp";
import { paymentRef, signRefund, signSale } from "@jinjja/sdk";
import type { Ctx } from "../context.ts";
import { logEvent, type SaleRow } from "../lib/db.ts";

/**
 * The attestor bridges "HSP settled this payment" onto HSK Chain. It never takes a caller's word:
 * it asks HSP itself (query_payment, same team name) and signs only a payment-safe/finalized,
 * attribution-verified payment to the expected recipient for at least the expected amount.
 */
async function confirm(ctx: Ctx, ref: { flowId: string; paymentRequestId: string }, expect: { payTo: string; minRaw: bigint }): Promise<PaymentState> {
  const st = await ctx.hsp("attestor").query(ref);
  if (!isSettled(st)) throw new Error(`attestor: payment ${ref.flowId} is ${st.status}`);
  if (!st.attributionVerified) throw new Error("attestor: payment not attributed to this team");
  if (!st.txHash) throw new Error("attestor: no transaction hash yet");
  if (st.payTo && getAddress(st.payTo) !== getAddress(expect.payTo)) throw new Error("attestor: recipient mismatch");
  const amountRaw = rawAmount(st);
  if (amountRaw !== undefined && amountRaw < expect.minRaw) throw new Error("attestor: amount below the price");
  return st;
}

/** Amount in raw token units if the gateway reports one. */
function rawAmount(st: PaymentState): bigint | undefined {
  const p = (st.raw.payment ?? st.raw) as Record<string, unknown>;
  const v = p.token_total_raw ?? p.amount_raw ?? p.value;
  try {
    return v === undefined ? undefined : BigInt(String(v));
  } catch {
    return undefined;
  }
}

export async function attestSale(ctx: Ctx, a: { sale: SaleRow; paidAt: number; payTo: string }): Promise<Hex> {
  const st = await confirm(ctx, { flowId: a.sale.flow_id, paymentRequestId: a.sale.payment_request_id }, { payTo: a.payTo, minRaw: BigInt(a.sale.amount_usd6) });
  const token = await ctx.token();
  const receipt = {
    signalId: BigInt(a.sale.signal_id),
    buyer: getAddress(a.sale.buyer),
    paymentRef: paymentRef(a.sale.payment_request_id),
    hspTxHash: (st.txHash as Hex) ?? zeroHash,
    paymentChainId: BigInt(token.chainId),
    amount: BigInt(a.sale.amount_usd6),
    paidAt: BigInt(a.paidAt),
  };
  const sig = await signSale(ctx.cfg.attestor, ctx.domain, receipt);
  logEvent(ctx.db, "attested-sale", a.sale.signal_id, { saleId: a.sale.id, hspTx: st.txHash, paymentChainId: token.chainId });
  return sig;
}

export async function attestRefund(ctx: Ctx, a: { sale: SaleRow; refundFlowId: string; refundRequestId: string }): Promise<Hex> {
  if (a.sale.sale_index === null) throw new Error("attestor: sale not recorded on chain yet");
  const st = await confirm(ctx, { flowId: a.refundFlowId, paymentRequestId: a.refundRequestId }, { payTo: a.sale.payer, minRaw: BigInt(a.sale.amount_usd6) });
  const receipt = {
    signalId: BigInt(a.sale.signal_id),
    saleIndex: BigInt(a.sale.sale_index),
    refundRef: paymentRef(a.refundRequestId),
    hspTxHash: st.txHash as Hex,
    amount: BigInt(a.sale.amount_usd6),
  };
  const sig = await signRefund(ctx.cfg.attestor, ctx.domain, receipt);
  logEvent(ctx.db, "attested-refund", a.sale.signal_id, { saleId: a.sale.id, hspTx: st.txHash });
  return sig;
}

/** Rebuild the receipt struct the attestor signed (for submitting it on chain). */
export async function saleReceiptOf(ctx: Ctx, s: SaleRow) {
  const token = await ctx.token();
  return {
    signalId: BigInt(s.signal_id),
    buyer: getAddress(s.buyer),
    paymentRef: paymentRef(s.payment_request_id),
    hspTxHash: (s.hsp_tx as Hex) ?? zeroHash,
    paymentChainId: BigInt(token.chainId),
    amount: BigInt(s.amount_usd6),
    paidAt: BigInt(s.paid_at ?? 0),
  };
}

export function refundReceiptOf(s: SaleRow) {
  return {
    signalId: BigInt(s.signal_id),
    saleIndex: BigInt(s.sale_index ?? 0),
    refundRef: paymentRef(s.refund_request_id ?? ""),
    hspTxHash: s.refund_hsp_tx as Hex,
    amount: BigInt(s.amount_usd6),
  };
}
