import type { Address, Hex } from "viem";

/** The eight tools of the HSP Agentic Payment MCP server, in flow order. */
export const HSP_TOOLS = [
  "get_chain_config",
  "create_order",
  "get_order",
  "prepare_payment",
  "finalize_payment",
  "estimate_fee",
  "submit_payment",
  "query_payment",
] as const;
export type HspTool = (typeof HSP_TOOLS)[number];

export type PaymentProtocol = "eip3009" | "permit2";

/** One payable token as advertised by `get_chain_config`. */
export interface HspToken {
  network: string;
  chainId: number;
  symbol: string;
  address: Address;
  decimals: number;
  protocol: PaymentProtocol;
  /** EIP-712 domain version of the token (EIP-3009 tokens). */
  version?: string;
  permit2Spender?: Address;
}

export interface Eip712Payload {
  domain: Record<string, unknown>;
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
}

/** What `prepare_payment` returns: a locked 5-minute quote and the typed data to sign. */
export interface PreparedPayment {
  eip712: Eip712Payload;
  cart_hash: string;
  token_total_raw: string;
  quote_expires_at?: string;
  pay_to?: string;
  payer?: string;
  payment_request_id?: string;
  payment_payload: unknown;
  payment_mandate_contents: unknown;
  gas_fee_advanced?: boolean;
  [k: string]: unknown;
}

export interface OrderRef {
  flowId: string;
  paymentRequestId: string;
  paymentUrl?: string;
}

/** Payment statuses from the HSP guide. */
export const POLLING_STATUSES = [
  "payment-submitted",
  "payment-verified",
  "payment-processing",
  "payment-included",
  "payment-timeout",
] as const;
export const SETTLED_STATUSES = ["payment-safe", "payment-finalized"] as const;
export const FAILED_STATUSES = ["payment-failed"] as const;

export interface PaymentState {
  status: string;
  statusReason?: string;
  txHash?: Hex;
  network?: string;
  payTo?: string;
  payer?: string;
  attributionVerified: boolean;
  raw: Record<string, unknown>;
}

/** A trace event: every gateway call is observable (the UI streams these). */
export interface HspEvent {
  at: number;
  tool: HspTool;
  ok: boolean;
  ms: number;
  args: Record<string, unknown>;
  result?: unknown;
  error?: string;
}
