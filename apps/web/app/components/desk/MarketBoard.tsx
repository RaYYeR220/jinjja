"use client";

import Link from "next/link";
import { bondLockedUsd } from "@/lib/edge";
import { humanDuration, short, usd } from "@/lib/format";
import type { Check, DeskState, Signal } from "@/lib/types";
import { Countdown } from "../Countdown";
import { TxLink } from "../Links";
import { SellerRecordLine } from "../SellerRecord";

export function MarketBoard({ state, activeId, onBuy }: { state: DeskState | null; activeId: number | null; onBuy: (s: Signal) => void }) {
  const onSale = state ? state.signals.filter((s) => s.outcome === "open" && s.onSale) : [];
  return (
    <section className="panel" aria-labelledby="board-title">
      <header className="panel-head">
        <h2 id="board-title" className="panel-title">
          Calls on sale
        </h2>
        <span className="faint small">{state ? `${onSale.length} sealed, direction hidden` : "loading"}</span>
      </header>
      {!state ? (
        <p className="empty">Connecting to the desk…</p>
      ) : onSale.length === 0 ? (
        <p className="empty">No calls on sale right now. The next one is sealed when a seller has a view.</p>
      ) : (
        <ul className="board">
          {onSale.map((s) => (
            <CallCard key={s.id} s={s} state={state} busy={activeId !== null} active={activeId === s.id} onBuy={() => onBuy(s)} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** The desk's trader has one wallet; a visitor buys with it, so its earlier decision on this call decides what a visitor can do. */
function traderDecision(state: DeskState, id: number): { bought: boolean; failed: string[] } | null {
  const d = state.decisions.find((x) => x.signal_id === id);
  if (!d) return null;
  let failed: string[] = [];
  try {
    failed = (JSON.parse(d.checks) as Check[]).filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`);
  } catch {
    /* keep empty */
  }
  return { bought: d.action === "buy", failed };
}

function CallCard({ s, state, busy, active, onBuy }: { s: Signal; state: DeskState; busy: boolean; active: boolean; onBuy: () => void }) {
  const seller = state.sellers.find((x) => x.key === s.seller);
  const sold = s.sales.length;
  const soldOut = sold >= s.maxSales;
  const d = active ? null : traderDecision(state, s.id);
  return (
    <li className={`card call ${active ? "is-active" : ""}`}>
      <div className="call-head">
        <Link href={`/sellers/${s.seller}`} className="call-seller">
          {seller?.name ?? s.seller}
        </Link>
        <span className="call-market">{s.market}</span>
        <Link href={`/calls/${s.id}`} className="mono faint call-id">
          #{s.id}
        </Link>
        <span className="call-timer small">
          <span className="faint">sale ends </span>
          <Countdown to={s.saleEnd} done="closed" />
        </span>
      </div>
      <p className="call-teaser">{s.teaser}</p>
      <dl className="call-facts">
        <div>
          <dt>call</dt>
          <dd>
            ≥<span className="mono">{s.thresholdBps}</span> bps in {humanDuration(s.resolveAt - s.saleEnd)}
          </dd>
        </div>
        <div>
          <dt>price</dt>
          <dd className="mono">{usd(s.priceUsd)}</dd>
        </div>
        <div>
          <dt>sold</dt>
          <dd className="mono">
            {sold}/{s.maxSales}
          </dd>
        </div>
        <div>
          <dt>bond locked</dt>
          <dd className="mono" title="price × max sales × 125%, locked by the book at seal time">
            {usd(bondLockedUsd(s))}
          </dd>
        </div>
        <div className="call-facts-wide">
          <dt>seller record</dt>
          <dd>
            <SellerRecordLine seller={seller} signals={state.signals} />
          </dd>
        </div>
      </dl>
      <div className="call-seal">
        <span className="faint small">seal</span> <span className="mono small" title={s.commitHash}>{short(s.commitHash, 10, 8)}</span> <TxLink tx={s.tx.commit} label="commit tx" />
      </div>
      {d && !d.bought && d.failed.length > 0 && <p className="faint small">The trader&apos;s policy skipped it: {d.failed.join("; ")}.</p>}
      <button type="button" className="btn btn-primary btn-block" onClick={onBuy} disabled={busy || soldOut || !!d?.bought}>
        {soldOut ? "Sold out" : active ? "Buying…" : d?.bought ? "The desk's trader holds this call" : `Buy this call · ${usd(s.priceUsd)}`}
      </button>
    </li>
  );
}
