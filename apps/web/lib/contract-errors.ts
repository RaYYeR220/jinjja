/**
 * Custom errors of JinjjaBook and JinjjaVault by selector (from contracts/out ABIs), so a refusal the
 * desk relays as raw revert data reads as the rule that refused it.
 */
const ERRORS: Record<string, [name: string, meaning?: string]> = {
  "0xa0094ce3": ["AlreadyAnchored()"],
  "0xa89ac151": ["AlreadyRevealed()"],
  "0x8ff14e0d": ["BadReveal()", "the reveal does not match the seal"],
  "0x5cd5d233": ["BadSignature()", "the receipt is not signed by the attestor"],
  "0xbb168973": ["CommitReused()"],
  "0x18fda80c": ["InsufficientFreeBond()", "the seller's free bond cannot cover this call"],
  "0xddafad98": ["NotOpen()", "the call is already judged"],
  "0xbb7c9f73": ["NotWrong()", "only a wrong call can be slashed"],
  "0x9fe7fef1": ["ObserveFailed()"],
  "0xd29fe6d9": ["PaidOutsideWindow()", "the payment landed after the sale window"],
  "0x15a81232": ["PaymentRefUsed()", "this HSP payment is already recorded"],
  "0xced35caa": ["RefundRefUsed()"],
  "0xc4d7956c": ["RefundTooSmall()"],
  "0x29feed6e": ["RefundWindowOpen()", "the seller still has time to refund through HSP"],
  "0xf062e0d9": ["SaleNotPending()", "this sale is already refunded or slashed"],
  "0xb69bc7bb": ["SlotBusy(uint256)", "the seller already has an open call on this market"],
  "0x52df9fe5": ["SoldOut()"],
  "0x085de625": ["TooEarly()", "the chain's clock has not reached that time yet"],
  "0x949ce241": ["Underpaid()"],
  "0xd8ac9325": ["UnknownMarket()"],
  "0x8166ae2a": ["UnknownSignal()"],
  "0x48472343": ["AssetNotAllowed()", "the owner has not allowed this asset"],
  "0xb0782df7": ["Cooldown()", "the vault's minimum time between trades has not passed"],
  "0x5c8b3eb2": ["DailyLossLimit()", "the daily loss breaker is tripped"],
  "0xd93c0665": ["EnforcedPause()", "the vault is paused"],
  "0x25fc8f99": ["ExposureTooHigh()", "the trade would exceed the exposure cap"],
  "0x65138852": ["InsufficientPosition()"],
  "0xabf0f034": ["NoPosition()"],
  "0x0d9ab13f": ["NotAgent()"],
  "0xe0c3b99c": ["NotStopped()", "the price is above the stop-loss"],
  "0x04213078": ["TradeTooLarge()", "the trade is above the per-trade cap"],
  "0xc97d95cf": ["UnknownAsset()"],
  "0x1f2a2005": ["ZeroAmount()"],
};

const BY_NAME = new Map(Object.values(ERRORS).map(([name, meaning]) => [name.slice(0, name.indexOf("(")), meaning]));

/**
 * The desk sends decoded errors (`"slash: RefundWindowOpen()"`): keep its text and add what the rule
 * means. Older desks send viem's raw "reverted with the following signature: 0x…": decode that here.
 */
export function explainRevert(msg: string): string {
  const named = /\b([A-Z][A-Za-z]+)\([^)]*\)/.exec(msg);
  if (named && !/signature/.test(msg)) {
    const meaning = BY_NAME.get(named[1]!);
    return meaning && !msg.includes(meaning) ? `${msg}: ${meaning}` : msg;
  }
  const m = /(?:signature:?\s*"?)(0x[0-9a-fA-F]{8})\b/.exec(msg);
  if (!m) return msg;
  const e = ERRORS[m[1]!.toLowerCase()];
  if (!e) return msg;
  const fn = /function "(\w+)"/.exec(msg)?.[1];
  const prefix = msg.split(/The contract function/)[0]?.trim();
  return `${prefix ? `${prefix} ` : ""}${fn ? `${fn}() reverted with ` : ""}${e[0]}${e[1] ? `: ${e[1]}` : ""}`;
}
