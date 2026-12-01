"use client";

import { usd } from "@/lib/format";
import { useDesk } from "@/lib/useDesk";
import { AddressLink } from "../Links";
import { Section, Stat } from "../Section";

/** Totals summed from each seller's on-chain record in the book. */
export function LiveBook() {
  const { state, error } = useDesk();
  const sum = (k: "calls" | "sold" | "right" | "wrong" | "voided" | "refunded" | "refundedOnTime" | "slashed") =>
    state ? state.sellers.reduce((a, s) => a + (s.stats?.[k] ?? 0), 0) : null;
  const bond = state ? state.sellers.reduce((a, s) => a + s.bondUsd, 0) : null;
  const locked = state ? state.sellers.reduce((a, s) => a + s.lockedUsd, 0) : null;
  const onSale = state ? state.signals.filter((s) => s.onSale).length : null;
  const v = (n: number | null) => (n === null ? "—" : String(n));
  return (
    <Section
      id="live"
      eyebrow="Live book"
      title="What the book says right now."
      lede={
        state ? (
          <>
            Read from the JinjjaBook <AddressLink address={state.book} /> on chain {state.chainId}. Refreshes every few seconds.
          </>
        ) : error ? (
          "The desk is not answering, so there is nothing live to show. The numbers appear as soon as it is back."
        ) : (
          "Connecting to the desk…"
        )
      }
    >
      <div className="stats">
        <Stat label="calls sealed" value={v(sum("calls"))} />
        <Stat label="on sale now" value={v(onSale)} tone="accent" />
        <Stat label="sales" value={v(sum("sold"))} />
        <Stat label="right" value={v(sum("right"))} tone="ok" />
        <Stat label="wrong" value={v(sum("wrong"))} tone="danger" />
        <Stat label="void" value={v(sum("voided"))} />
        <Stat label="refunded through HSP" value={v(sum("refunded"))} note={state ? `${sum("refundedOnTime")} on time` : undefined} />
        <Stat label="slashed" value={v(sum("slashed"))} tone="danger" />
        <Stat label="bond posted" value={bond === null ? "—" : usd(bond)} />
        <Stat label="bond locked" value={locked === null ? "—" : usd(locked)} />
      </div>
    </Section>
  );
}
