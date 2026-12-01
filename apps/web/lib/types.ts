/** Shapes served by the desk API (apps/desk/src/server.ts). */

export type Outcome = "open" | "right" | "wrong" | "void";

export interface Sale {
  id: number;
  saleIndex: number | null;
  buyer: string;
  amountUsd: number;
  status: string;
  hspTx: string | null;
  hspNetwork: string | null;
  recordTx: string | null;
  refund: { status: string | null; hspTx: string | null; recordTx: string | null; refused: boolean };
  slashTx: string | null;
}

export interface Signal {
  id: number;
  seller: string;
  market: string;
  marketId: number;
  thresholdBps: number;
  priceUsd: number;
  maxSales: number;
  confidence: number;
  teaser: string;
  commitHash: string;
  /** unix seconds, desk (chain) clock */
  committedAt: number;
  saleEnd: number;
  resolveAt: number;
  onSale: boolean;
  /** unix s; set at resolution for wrong calls: refunds are due before it, slashing opens after it */
  refundDeadline: number | null;
  /** unix s while the call is held for the visitor who asked for it */
  reservedUntil: number | null;
  direction: 1 | -1 | null;
  outcome: Outcome;
  startTick: number | null;
  endTick: number | null;
  moveBps: number | null;
  tx: { commit: string | null; reveal: string | null; resolve: string | null };
  sales: Sale[];
}

export interface StoredEvent {
  id: number;
  kind: string;
  ref: string | null;
  json: string;
  at: number;
}

export interface SignalDetail extends Signal {
  events: StoredEvent[];
}

export interface SellerStats {
  calls: number;
  sold: number;
  right: number;
  wrong: number;
  voided: number;
  refunded: number;
  refundedOnTime: number;
  slashed: number;
}

export interface SellerView {
  key: string;
  name: string;
  tagline: string;
  operator: string;
  refuses: boolean;
  bondUsd: number;
  lockedUsd: number;
  stats: SellerStats | null;
  card: string;
}

export interface TradeRow {
  id: number;
  signal_id: number | null;
  market_id: number;
  side: string;
  amount_in: string;
  amount_out: string | null;
  tx: string | null;
  status: string;
  reason: string;
  at: number;
}

export interface DecisionRow {
  id: number;
  signal_id: number;
  action: "buy" | "skip";
  checks: string;
  note: string;
  at: number;
}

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

export interface VaultPosition {
  symbol: string;
  qty: number;
  costUsd: number;
  valueUsd: number;
  pnlUsd: number;
}

export interface VaultState {
  address: string;
  paused: boolean;
  navUsd: number;
  usdtUsd: number;
  positions: VaultPosition[];
  pnlTodayUsd: number;
  risk: {
    maxTradeUsd: number;
    maxExposureBps: number;
    maxDailyLossBps: number;
    minSecondsBetweenTrades: number;
    maxSlippageBps: number;
    stopLossBps: number;
    assets: string[];
  };
}

export interface DeskState {
  /** unix s, the desk (chain) clock */
  serverTime?: number;
  chainId: number;
  book: string;
  vault: string | null;
  explorer: string;
  hsp: { network: string; explorer: string; merchantName: string };
  sellers: SellerView[];
  signals: Signal[];
  trades: TradeRow[];
  decisions: DecisionRow[];
  vaultState: VaultState | null;
}

export interface DeskEvent {
  id: number;
  kind: string;
  ref: string | null;
  data: Record<string, unknown>;
  at: number;
}

export interface MarketSnapshot {
  market: string;
  at: number;
  spotTick: number;
  twap5mTick: number;
  poolPrice: number;
  twapPrice: number;
  refPrice?: number;
  apro?: { price: number; ageSec: number };
  gapBps?: number;
  closes: number[];
  twapPrice1hAgo?: number;
}

/** HSP payment terms a seller returns over A2A (`jinjja.terms`). */
export interface Terms {
  signalId: number;
  flowId: string;
  paymentRequestId: string;
  payTo: string;
  priceUsd: number;
  network: string;
  token: string;
  expiresAt: number;
  commitHash: string;
  saleEnd: number;
}

export interface Quote {
  eip712: { domain?: Record<string, unknown>; primaryType?: string; message?: Record<string, unknown>; types?: unknown };
  cart_hash?: string;
  token_total_raw: string;
  quote_expires_at?: string;
  pay_to?: string;
  payer?: string;
  payment_request_id?: string;
  [k: string]: unknown;
}

export interface PaymentState {
  status: string;
  statusReason?: string;
  txHash?: string;
  network?: string;
  payTo?: string;
  payer?: string;
  attributionVerified: boolean;
}

export type RunStep = { at: number } & (
  | { kind: "terms"; terms: Terms }
  | { kind: "order"; order: unknown }
  | { kind: "quote"; quote: Quote }
  | { kind: "signed"; signature: string }
  | { kind: "finalized" }
  | { kind: "submitted"; response: unknown }
  | { kind: "status"; state: PaymentState }
  | { kind: "reveal"; direction: 1 | -1; sealed: boolean }
  | { kind: "trade"; tx?: string; status: string; reason: string }
);

export interface Run {
  id: string;
  signalId: number;
  steps: RunStep[];
  waiting?: "sign" | "submit";
  done?: boolean;
  error?: string;
  result?: { terms: Terms; direction: 1 | -1; hspTx?: string; saleId: number };
}

export interface ChatReply {
  reply: string;
  intent: { intent: string; [k: string]: unknown };
  parsedBy: "model" | "rules";
  data?: unknown;
}

export interface ChainHealth {
  at: number;
  ccip: { cursed: boolean | null; lanes: { name: string; supported: boolean | null }[]; note: string };
  feeds: { pair: string; price: number | null; ageSec: number | null; stale: boolean }[];
}
