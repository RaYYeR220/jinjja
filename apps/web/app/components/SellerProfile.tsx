"use client";

import Link from "next/link";
import { edgeOf } from "@/lib/edge";
import { humanDuration, signed, usd } from "@/lib/format";
import { PERSONAS } from "@/lib/personas";
import type { ReplaySeller } from "@/lib/replay";
import { useDesk } from "@/lib/useDesk";
import { AddressLink } from "./Links";
import { Stat } from "./Section";
import { Pill, Verdict } from "./Verdict";

export function SellerProfile({ sellerKey, replay, hours }: { sellerKey: string; replay?: ReplaySeller; hours: number }) {
  const { state, error } = useDesk();
  const s = state?.sellers.find((x) => x.key === sellerKey);
  const persona = PERSONAS[sellerKey];

  if (!persona && state && !s) {
    return (
      <div className="page">
        <h1 className="page-title">No seller called “{sellerKey}”</h1>
        <p className="muted">
          The desk runs four sellers. <Link href="/#sellers">See them all</Link>.
        </p>
      </div>
    );
  }

  const st = s?.stats;
  const calls = state ? state.signals.filter((x) => x.seller === sellerKey) : [];
  const e = state ? edgeOf(state.signals, sellerKey) : null;

  return (
    <div className="page">
      <p className="eyebrow">
        <Link href="/#sellers">Sellers</Link> / {s?.name ?? persona?.name ?? sellerKey}
      </p>
      <div className="call-title">
        <h1 className="page-title">{s?.name ?? persona?.name ?? sellerKey}</h1>
        {s?.refuses && <Pill tone="danger">refuses refunds: its bond pays instead</Pill>}
      </div>
      <p className="lede">{s?.tagline ?? persona?.tagline}</p>
      <p className="muted small">
        Operator <AddressLink address={s?.operator} /> ·{" "}
        {s ? (
          <a href={s.card} target="_blank" rel="noreferrer">
            A2A agent card
          </a>
        ) : (
          "A2A agent card"
        )}
        {!state && error && <span className="faint"> · desk not answering</span>}
      </p>

      <section className="panel">
        <h2 className="panel-title">On-chain record</h2>
        <p className="faint small">Read from the JinjjaBook. The seller cannot edit it.</p>
        <div className="stats stats-4">
          <Stat label="calls sealed" value={st ? st.calls : "—"} />
          <Stat label="sold" value={st ? st.sold : "—"} />
          <Stat label="right" value={st ? st.right : "—"} tone="ok" />
          <Stat label="wrong" value={st ? st.wrong : "—"} tone="danger" />
          <Stat label="void" value={st ? st.voided : "—"} />
          <Stat label="refunded through HSP" value={st ? st.refunded : "—"} note={st ? `${st.refundedOnTime} on time` : undefined} />
          <Stat label="slashed" value={st ? st.slashed : "—"} tone="danger" />
          <Stat label="bond" value={s ? usd(s.bondUsd) : "—"} note={s ? `${usd(s.lockedUsd)} locked · ${usd(s.bondUsd - s.lockedUsd)} free` : undefined} />
        </div>
      </section>

      <div className="call-grid">
        <section className="panel">
          <h2 className="panel-title">Edge on the live book</h2>
          {e && e.judged > 0 ? (
            <>
              <div className="stats stats-2">
                <Stat label="right" value={`${Math.round(e.hit * 100)}%`} />
                <Stat label="coin flip on the same windows" value={`${Math.round(e.coin * 100)}%`} />
              </div>
              <p className="faint small">
                From the last {e.judged} judged call{e.judged === 1 ? "" : "s"} the desk lists ({e.right} right), using the start and end ticks the book wrote on chain.
              </p>
            </>
          ) : (
            <p className="empty">{state ? "No judged calls yet." : "Connecting to the desk…"}</p>
          )}
        </section>
        <section className="panel">
          <h2 className="panel-title">Replay on {hours} h of real prices</h2>
          {replay ? (
            <>
              <div className="stats stats-2">
                <Stat label={`right (${replay.right}/${replay.calls})`} value={`${(replay.hitRate * 100).toFixed(1)}%`} />
                <Stat label="coin flip" value={`${(replay.coinFlipHitRate * 100).toFixed(1)}%`} />
              </div>
              <p className="small">
                Buying every call: <span className="mono">{usd(replay.buyerCostTipRoomUsd)}</span> in a tip room, <span className="mono tone-accent">{usd(replay.buyerCostJinjjaUsd)}</span> on Jinjja,{" "}
                <span className="mono">{usd(replay.refundedUsd)}</span> refunded.
              </p>
            </>
          ) : (
            <p className="empty">Not part of the replay.</p>
          )}
        </section>
      </div>

      <section className="panel">
        <h2 className="panel-title">Calls</h2>
        {!state ? (
          <p className="empty">Connecting to the desk…</p>
        ) : calls.length === 0 ? (
          <p className="empty">No calls from this seller in the desk&apos;s recent book.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>call</th>
                <th>market</th>
                <th>outcome</th>
                <th className="num">threshold</th>
                <th className="num hide-sm">horizon</th>
                <th className="num">move</th>
                <th className="num">price</th>
                <th className="num">sold</th>
              </tr>
            </thead>
            <tbody>
              {calls.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link className="mono" href={`/calls/${c.id}`}>
                      #{c.id}
                    </Link>
                  </td>
                  <td>{c.market}</td>
                  <td>
                    <Verdict outcome={c.outcome} />
                  </td>
                  <td className="num mono">≥{c.thresholdBps}</td>
                  <td className="num mono hide-sm">{humanDuration(c.resolveAt - c.saleEnd)}</td>
                  <td className="num mono">{c.moveBps === null ? "—" : signed(c.moveBps)}</td>
                  <td className="num mono">{usd(c.priceUsd)}</td>
                  <td className="num mono">
                    {c.sales.length}/{c.maxSales}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
