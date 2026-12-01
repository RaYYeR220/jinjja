"use client";

import Link from "next/link";
import { bondLockedUsd } from "@/lib/edge";
import { dirWord, humanDuration, signed, usd } from "@/lib/format";
import { useDesk, useDeskNow, useSignal } from "@/lib/useDesk";
import { ResolveButton } from "./Actions";
import { Countdown } from "./Countdown";
import { EventList, type EventItem } from "./EventList";
import { AddressLink, TxLink } from "./Links";
import { SaleRows } from "./SaleRows";
import { Verdict } from "./Verdict";

const unix = (sec: number) => new Date(sec * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function CallView({ id }: { id: number }) {
  const { state } = useDesk();
  const { data: s, error } = useSignal(id);
  const now = useDeskNow(2000);

  if (!s) {
    return (
      <div className="page">
        <p className="eyebrow">
          <Link href="/app">Desk</Link> / call #{id}
        </p>
        <h1 className="page-title">Call #{id}</h1>
        <p className="empty">{error ? (error === "not found" ? "The desk has no call with this number." : `The desk did not answer: ${error}`) : "Loading the call…"}</p>
      </div>
    );
  }

  const seller = state?.sellers.find((x) => x.key === s.seller);
  const events: EventItem[] = s.events
    .map((e) => {
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(e.json) as Record<string, unknown>;
      } catch {
        /* keep empty */
      }
      return { id: e.id, kind: e.kind, ref: e.ref, data, at: e.at };
    })
    .reverse();
  const due = s.outcome === "open" && now !== null && now >= s.resolveAt;
  const dirMove = s.moveBps !== null && s.direction ? s.moveBps * s.direction : null;

  return (
    <div className="page">
      <p className="eyebrow">
        <Link href="/app">Desk</Link> / call #{s.id}
      </p>
      <div className="call-title">
        <h1 className="page-title">
          Call #{s.id} · {s.market}
        </h1>
        <Verdict outcome={s.outcome} />
        {s.onSale && <span className="pill pill-accent">on sale</span>}
      </div>
      <p className="muted">
        Sold by <Link href={`/sellers/${s.seller}`}>{seller?.name ?? s.seller}</Link>. “{s.teaser}”
      </p>

      <div className="call-grid">
        <section className="panel">
          <h2 className="panel-title">Terms</h2>
          <dl className="kv">
            <div>
              <dt>call</dt>
              <dd>
                {dirWord(s.direction)} ≥<span className="mono">{s.thresholdBps}</span> bps in {humanDuration(s.resolveAt - s.saleEnd)}
              </dd>
            </div>
            <div>
              <dt>price</dt>
              <dd className="mono">{usd(s.priceUsd)}</dd>
            </div>
            <div>
              <dt>sales</dt>
              <dd className="mono">
                {s.sales.length}/{s.maxSales}
              </dd>
            </div>
            <div>
              <dt>bond locked at seal</dt>
              <dd className="mono">{usd(bondLockedUsd(s))}</dd>
            </div>
            <div>
              <dt>sealed</dt>
              <dd className="mono">{unix(s.committedAt)}</dd>
            </div>
            <div>
              <dt>sale ends</dt>
              <dd className="mono">
                {unix(s.saleEnd)}
                {s.outcome === "open" && now !== null && now < s.saleEnd && (
                  <span className="faint">
                    {" "}
                    (<Countdown to={s.saleEnd} />)
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt>judged at</dt>
              <dd className="mono">
                {unix(s.resolveAt)}
                {s.outcome === "open" && now !== null && now < s.resolveAt && (
                  <span className="faint">
                    {" "}
                    (<Countdown to={s.resolveAt} />)
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt>seller</dt>
              <dd>
                <AddressLink address={seller?.operator} />
              </dd>
            </div>
          </dl>
          <h3 className="sub-title">Seal</h3>
          <p className="mono break small">{s.commitHash}</p>
          <p className="faint small">keccak256(chainId, book, seller, marketId, direction, salt), written before the sale opened.</p>
        </section>

        <section className="panel">
          <h2 className="panel-title">Verdict</h2>
          {s.outcome === "open" ? (
            <>
              <p className="muted">{due ? "The horizon has passed. Anyone can judge it now." : "Not judged yet. The pool decides at the horizon."}</p>
              {due && <ResolveButton signalId={s.id} />}
            </>
          ) : (
            <dl className="kv">
              <div>
                <dt>outcome</dt>
                <dd>
                  <Verdict outcome={s.outcome} />
                </dd>
              </div>
              <div>
                <dt>start tick</dt>
                <dd className="mono">{s.startTick ?? "—"}</dd>
              </div>
              <div>
                <dt>end tick</dt>
                <dd className="mono">{s.endTick ?? "—"}</dd>
              </div>
              <div>
                <dt>move</dt>
                <dd>
                  <span className="mono">{s.moveBps === null ? "—" : `${signed(s.moveBps)} bps`}</span>
                  {dirMove !== null && (
                    <span className="faint">
                      {" "}
                      ({signed(dirMove)} called way, needed ≥{s.thresholdBps})
                    </span>
                  )}
                </dd>
              </div>
              {s.refundDeadline !== null && (
                <div>
                  <dt>refunds due by</dt>
                  <dd className="mono">
                    {unix(s.refundDeadline)}
                    {now !== null && now < s.refundDeadline && (
                      <span className="faint">
                        {" "}
                        (<Countdown to={s.refundDeadline} />)
                      </span>
                    )}
                  </dd>
                </div>
              )}
            </dl>
          )}
          <h3 className="sub-title">Transactions on HSK Chain</h3>
          <dl className="kv kv-tight">
            <div>
              <dt>seal</dt>
              <dd>
                <TxLink tx={s.tx.commit} />
              </dd>
            </div>
            <div>
              <dt>reveal</dt>
              <dd>
                <TxLink tx={s.tx.reveal} />
              </dd>
            </div>
            <div>
              <dt>verdict</dt>
              <dd>
                <TxLink tx={s.tx.resolve} />
              </dd>
            </div>
          </dl>
        </section>
      </div>

      <section className="panel">
        <h2 className="panel-title">Sales</h2>
        <p className="faint small">Payments are on the HSP payment network{state ? ` (${state.hsp.network})` : ""}; records, refunds and slashes are on HSK Chain.</p>
        <SaleRows s={s} />
      </section>

      <section className="panel">
        <h2 className="panel-title">Lifecycle</h2>
        <EventList items={events} empty="No events recorded for this call yet." />
      </section>
    </div>
  );
}
