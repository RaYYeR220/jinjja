"use client";

import Link from "next/link";
import { useState } from "react";
import { dirWord, humanDuration, signed, usd } from "@/lib/format";
import type { DeskState, Signal } from "@/lib/types";
import { useDeskNow } from "@/lib/useDesk";
import { ResolveButton } from "../Actions";
import { Countdown } from "../Countdown";
import { TxLink } from "../Links";
import { SaleRows } from "../SaleRows";
import { Verdict } from "../Verdict";

const name = (state: DeskState, key: string) => state.sellers.find((x) => x.key === key)?.name ?? key;

/** Calls past their sale window: waiting for the horizon, due for judging. */
export function PendingCalls({ state }: { state: DeskState | null }) {
  const now = useDeskNow(2000);
  if (!state) return null;
  const rows = state.signals.filter((s) => s.outcome === "open" && !s.onSale);
  return (
    <section className="panel" aria-labelledby="pending-title">
      <header className="panel-head">
        <h2 id="pending-title" className="panel-title">
          Waiting for the pool
        </h2>
        <span className="faint small">sale closed, judged at the horizon</span>
      </header>
      {rows.length === 0 ? (
        <p className="empty">Nothing waiting. Calls land here when their sale window closes.</p>
      ) : (
        <ul className="rows">
          {rows.map((s) => {
            const due = now !== null && now >= s.resolveAt;
            return (
              <li key={s.id} className="row">
                <div className="row-main">
                  <Link href={`/calls/${s.id}`} className="mono">
                    #{s.id}
                  </Link>{" "}
                  <span>{name(state, s.seller)}</span> <span className="faint">· {s.market}</span>
                  <span className="faint small">
                    {" "}
                    · ≥{s.thresholdBps} bps · {s.direction ? `called ${dirWord(s.direction)}` : "not revealed yet"} · {s.sales.length} sold
                  </span>
                </div>
                <div className="row-side">
                  {due ? (
                    <ResolveButton signalId={s.id} />
                  ) : (
                    <span className="small">
                      <span className="faint">judged in </span>
                      <Countdown to={s.resolveAt} />
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const FIRST = 12;

export function JudgedFeed({ state }: { state: DeskState | null }) {
  const [all, setAll] = useState(false);
  if (!state) return null;
  const judged = state.signals.filter((s) => s.outcome !== "open");
  const shown = all ? judged : judged.slice(0, FIRST);
  return (
    <section className="panel" aria-labelledby="judged-title">
      <header className="panel-head">
        <h2 id="judged-title" className="panel-title">
          Judged by the pool
        </h2>
        <span className="faint small">5-minute TWAP at sale end vs at the horizon</span>
      </header>
      {judged.length === 0 ? (
        <p className="empty">No call has been judged yet. The first verdict lands when a horizon passes.</p>
      ) : (
        <>
          <ul className="rows">
            {shown.map((s) => (
              <JudgedRow key={s.id} s={s} state={state} />
            ))}
          </ul>
          {judged.length > FIRST && (
            <button type="button" className="btn btn-ghost btn-sm more" onClick={() => setAll((x) => !x)}>
              {all ? "Show the latest only" : `Show all ${judged.length}`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function JudgedRow({ s, state }: { s: Signal; state: DeskState }) {
  const move = s.moveBps;
  const dirMove = move !== null && s.direction ? move * s.direction : null;
  return (
    <li className="row judged">
      <div className="judged-head">
        <Link href={`/calls/${s.id}`} className="mono">
          #{s.id}
        </Link>
        <span>{name(state, s.seller)}</span>
        <span className="faint">{s.market}</span>
        <Verdict outcome={s.outcome} />
      </div>
      <div className="judged-facts small">
        <span>
          called <strong>{dirWord(s.direction)}</strong> ≥<span className="mono">{s.thresholdBps}</span> bps in {humanDuration(s.resolveAt - s.saleEnd)}
        </span>
        {s.startTick !== null && s.endTick !== null && (
          <span className="mono">
            tick {s.startTick} → {s.endTick}
          </span>
        )}
        {move !== null && (
          <span>
            moved <span className="mono">{signed(move)}</span> bps
            {dirMove !== null && (
              <span className="faint">
                {" "}
                ({signed(dirMove)} in the called direction, needed ≥{s.thresholdBps})
              </span>
            )}
          </span>
        )}
        <span className="mono">{usd(s.priceUsd)}</span>
      </div>
      <div className="judged-links small">
        <span>
          <span className="faint">seal </span>
          <TxLink tx={s.tx.commit} />
        </span>
        <span>
          <span className="faint">reveal </span>
          <TxLink tx={s.tx.reveal} />
        </span>
        <span>
          <span className="faint">verdict </span>
          <TxLink tx={s.tx.resolve} />
        </span>
      </div>
      {s.sales.length > 0 && <SaleRows s={s} compact />}
    </li>
  );
}
