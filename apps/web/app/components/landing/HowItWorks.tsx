import { Section } from "../Section";

const STEPS = [
  {
    verb: "Seal",
    body: "Before a call goes on sale, the seller writes its seal to the JinjjaBook on HSK Chain: keccak256 of the chain, book, seller, market, direction and a secret salt. The book locks 125% of every possible sale from the seller's bond. Buyers see the market, threshold, horizon and price. Never the direction.",
    detail: "commit() · one open call per seller per market",
  },
  {
    verb: "Buy through HSP",
    body: "The trader agent asks the seller over A2A for payment terms, checks them against the seal and the seller's registered payout, then pays through HSP: quote, verify-before-sign, EIP-712 signature, submit, wait for payment-safe. The seller confirms the payment with HSP itself before it hands over the direction, and the trader checks that direction against the seal.",
    detail: "A2A jinjja.buy → jinjja.terms → HSP → jinjja.paid → jinjja.reveal",
  },
  {
    verb: "Judged by the pool",
    body: "No oracle and no referee. At the horizon anyone can call resolve(): the book reads the HSKSwap pool's own 5-minute TWAP at sale end and at the horizon in a single observe() call. Right means the price moved the called way by at least the threshold. A call that was never revealed counts as wrong.",
    detail: "resolve() · direction × (end − start) ≥ threshold",
  },
  {
    verb: "Refunded or slashed",
    body: "A wrong call owes every buyer a refund through HSP within 30 minutes, proven on chain with a receipt that carries the HSP transaction hash. If the seller refuses, anyone can slash: the bond pays the buyer 125% of the price in USDT on HSK Chain, and the seller's record shows it.",
    detail: "recordRefund() or slash() · every record is public",
  },
];

export function HowItWorks() {
  return (
    <Section id="how" eyebrow="How it works" title="Four steps, each one enforced on chain.">
      <ol className="steps">
        {STEPS.map((s, i) => (
          <li key={s.verb} className="step">
            <span className="step-n mono">{String(i + 1).padStart(2, "0")}</span>
            <h3 className="step-verb">{s.verb}</h3>
            <p className="step-body">{s.body}</p>
            <p className="step-detail mono">{s.detail}</p>
          </li>
        ))}
      </ol>
    </Section>
  );
}
