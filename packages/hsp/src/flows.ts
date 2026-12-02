import { getAddress, isAddressEqual, type Address, type Hex, type LocalAccount } from "viem";
import { buildCartMandate } from "./cart.ts";
import { HspError, type HspClient } from "./client.ts";
import {
  FAILED_STATUSES,
  SETTLED_STATUSES,
  type HspToken,
  type OrderRef,
  type PaymentState,
  type PreparedPayment,
} from "./types.ts";

/* ------------------------------------------------------------------ receiving side */

export interface OpenOrderInput {
  id: string;
  payTo: Address;
  amountUsd: string;
  label: string;
  token: HspToken;
  ttlSeconds?: number;
}

/** Receiving agent: publish payment terms as an HSP order and return the reference the payer needs. */
export async function openOrder(hsp: HspClient, o: OpenOrderInput): Promise<OrderRef & { expiresAt: number }> {
  const expiresAt = Date.now() + (o.ttlSeconds ?? 900) * 1000;
  const cart = buildCartMandate({ id: o.id, amountUsd: o.amountUsd, label: o.label, expiresAt, token: o.token, merchantName: hsp.merchantName });
  const ref = await hsp.createOrder(o.payTo, cart);
  return { ...ref, expiresAt };
}

/* ------------------------------------------------------------------ paying side */

/** What the payer agent agreed to pay, before it sees the gateway's quote. */
export interface PaymentExpectation {
  payTo: Address;
  token: HspToken;
  /** Upper bound for `token_total_raw` (price + gateway network fee). */
  maxRaw: bigint;
  /** Lower bound: the quote must cover at least the agreed price. */
  minRaw?: bigint;
}

export class PaymentRefused extends Error {
  constructor(readonly reason: string) {
    super(`payment refused: ${reason}`);
  }
}

/**
 * Verify-before-sign. The quote from `prepare_payment` must pay exactly the agreed recipient, from
 * this payer, in the agreed token on the agreed chain, for no more than the agreed ceiling, and the
 * authorization must not outlive the quote by much. Any mismatch refuses the payment (fails closed).
 */
export function checkQuote(p: PreparedPayment, payer: Address, e: PaymentExpectation, now = Date.now()): void {
  const t = p.eip712;
  const msg = (t?.message ?? {}) as Record<string, unknown>;
  const dom = (t?.domain ?? {}) as Record<string, unknown>;
  const raw = BigInt(p.token_total_raw);
  const fail = (r: string) => {
    throw new PaymentRefused(r);
  };
  if (e.token.protocol === "eip3009") {
    if (t.primaryType !== "TransferWithAuthorization") fail(`unexpected primaryType ${t.primaryType}`);
    if (!isAddressEqual(String(msg.to) as Address, e.payTo)) fail(`recipient ${String(msg.to)} is not the agreed ${e.payTo}`);
    if (!isAddressEqual(String(msg.from) as Address, payer)) fail(`payer ${String(msg.from)} is not this wallet`);
    if (BigInt(String(msg.value)) !== raw) fail(`signed value ${String(msg.value)} differs from token_total_raw ${raw}`);
    if (!isAddressEqual(String(dom.verifyingContract) as Address, e.token.address)) fail(`token ${String(dom.verifyingContract)} is not ${e.token.address}`);
    if (Number(dom.chainId) !== e.token.chainId) fail(`chain ${String(dom.chainId)} is not ${e.token.chainId}`);
    const validBefore = Number(msg.validBefore ?? 0);
    if (validBefore * 1000 > now + 60 * 60 * 1000) fail("authorization stays valid for more than an hour");
  } else {
    if (t.primaryType !== "PermitTransferFrom") fail(`unexpected primaryType ${t.primaryType}`);
    const permitted = (msg.permitted ?? {}) as Record<string, unknown>;
    if (!isAddressEqual(String(permitted.token) as Address, e.token.address)) fail("permit token mismatch");
    if (BigInt(String(permitted.amount)) !== raw) fail("permit amount differs from token_total_raw");
    if (e.token.permit2Spender && !isAddressEqual(String(msg.spender) as Address, e.token.permit2Spender)) fail("permit spender is not the gateway relayer");
  }
  if (p.pay_to && !isAddressEqual(p.pay_to as Address, e.payTo)) fail(`quote pay_to ${p.pay_to} is not the agreed ${e.payTo}`);
  if (raw > e.maxRaw) fail(`quote ${raw} exceeds the ceiling ${e.maxRaw}`);
  if (e.minRaw !== undefined && raw < e.minRaw) fail(`quote ${raw} is below the agreed price ${e.minRaw}`);
  if (p.quote_expires_at && Date.parse(p.quote_expires_at) <= now) fail("quote already expired");
}

/**
 * The gateway serialises numbers in its EIP-712 payload as strings (`chainId: "0xaa36a7"`,
 * `value: "50006"`). Signers hash a hex *string* differently from the number it spells, so the
 * signature would not verify. Convert every integer field to a bigint (and chainId to a number)
 * exactly as typed, and drop the EIP712Domain entry the signer derives itself.
 */
export function normalizeTypedData(t: PreparedPayment["eip712"]) {
  const { EIP712Domain: _drop, ...types } = t.types as Record<string, { name: string; type: string }[]>;
  const isInt = (ty: string) => /^u?int\d*$/.test(ty);
  const conv = (ty: string, v: unknown): unknown => {
    if (isInt(ty) && (typeof v === "string" || typeof v === "number")) return BigInt(v);
    const struct = types[ty];
    if (struct && v && typeof v === "object") return Object.fromEntries(struct.map((f) => [f.name, conv(f.type, (v as Record<string, unknown>)[f.name])]));
    return v;
  };
  const domain = { ...t.domain } as Record<string, unknown>;
  if (domain.chainId !== undefined) domain.chainId = Number(BigInt(domain.chainId as string | number));
  return { domain, types, primaryType: t.primaryType, message: conv(t.primaryType, t.message) };
}

export interface PayOptions {
  flowId: string;
  paymentRequestId?: string;
  account: LocalAccount;
  expect: PaymentExpectation;
  /**
   * The guide requires explicit approval before signing and again before submitting. An autonomous
   * agent answers from its owner's standing policy; a demo answers from the visitor's click.
   */
  approve?: (stage: "sign" | "submit", q: PreparedPayment) => Promise<boolean> | boolean;
  onStep?: (step: PayStep) => void;
  pollMs?: number;
  timeoutMs?: number;
}

export type PayStep =
  | { kind: "order"; order: unknown }
  | { kind: "quote"; quote: PreparedPayment }
  | { kind: "signed"; signature: Hex }
  | { kind: "finalized" }
  | { kind: "submitted"; response: unknown }
  | { kind: "status"; state: PaymentState };

export interface PayResult {
  flowId: string;
  paymentRequestId?: string;
  quote: PreparedPayment;
  state: PaymentState;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Payer agent flow: get_order → prepare_payment → verify → sign EIP-712 → finalize_payment →
 * submit_payment (exactly once) → query_payment until settled/failed. A 30043 or an expired quote
 * re-prepares and re-signs; nothing is ever re-submitted blindly.
 */
export async function payOrder(hsp: HspClient, o: PayOptions): Promise<PayResult> {
  const payer = getAddress(o.account.address);
  const order = await hsp.getOrder(o.flowId);
  o.onStep?.({ kind: "order", order });

  let quote: PreparedPayment | undefined;
  let mandate: unknown;
  for (let attempt = 0; attempt < 3 && mandate === undefined; attempt++) {
    quote = await hsp.prepare(o.flowId, payer, o.expect.token.protocol);
    o.onStep?.({ kind: "quote", quote });
    checkQuote(quote, payer, o.expect);
    if (o.approve && !(await o.approve("sign", quote))) throw new PaymentRefused("not approved for signing");
    const signature = await o.account.signTypedData(normalizeTypedData(quote.eip712) as never);
    o.onStep?.({ kind: "signed", signature });
    try {
      mandate = await hsp.finalize(signature, quote);
      o.onStep?.({ kind: "finalized" });
    } catch (e) {
      if (e instanceof HspError && (e.code === "30043" || /expire/i.test(e.message))) continue;
      throw e;
    }
  }
  if (mandate === undefined || !quote) throw new PaymentRefused("could not obtain a valid quote");
  if (o.approve && !(await o.approve("submit", quote))) throw new PaymentRefused("not approved for submission");

  let submitted: unknown;
  try {
    submitted = await hsp.submit(mandate);
  } catch (e) {
    // Uncertain outcome: never resubmit, only query the same payment.
    submitted = { status: "submit-uncertain", error: (e as Error).message };
  }
  o.onStep?.({ kind: "submitted", response: submitted });

  const state = await awaitSettlement(hsp, { flowId: o.flowId, paymentRequestId: o.paymentRequestId ?? quote.payment_request_id }, o);
  return { flowId: o.flowId, paymentRequestId: o.paymentRequestId ?? quote.payment_request_id, quote, state };
}

/** Poll `query_payment` until payment-safe/finalized/failed (guide: every 15 s; 10 min → pending). */
export async function awaitSettlement(
  hsp: HspClient,
  ref: { flowId?: string; paymentRequestId?: string },
  o: { pollMs?: number; timeoutMs?: number; onStep?: (s: PayStep) => void } = {},
): Promise<PaymentState> {
  const deadline = Date.now() + (o.timeoutMs ?? 10 * 60_000);
  let last: PaymentState | undefined;
  for (;;) {
    try {
      last = await hsp.query(ref);
      o.onStep?.({ kind: "status", state: last });
      if ((SETTLED_STATUSES as readonly string[]).includes(last.status)) return last;
      if ((FAILED_STATUSES as readonly string[]).includes(last.status)) return last;
    } catch (e) {
      // A failed query is not a failed payment; keep the identifiers and retry.
      if (Date.now() > deadline) throw e;
    }
    if (Date.now() > deadline) return last ?? { status: "pending-confirmation", attributionVerified: false, raw: {} };
    await sleep(o.pollMs ?? 15_000);
  }
}

export const isSettled = (s: PaymentState) => (SETTLED_STATUSES as readonly string[]).includes(s.status);
