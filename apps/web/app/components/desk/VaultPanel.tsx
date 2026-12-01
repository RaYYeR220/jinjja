"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { explainRevert } from "@/lib/contract-errors";
import { DeskError, getJson } from "@/lib/desk";
import { bpsPct, humanDuration, signedUsd, usd } from "@/lib/format";
import type { ChainHealth, DeskState } from "@/lib/types";
import { AddressLink, TxLink } from "../Links";
import { Pill } from "../Verdict";

export function VaultPanel({ state }: { state: DeskState | null }) {
  const v = state?.vaultState;
  const marketOf = (signalId: number | null, marketId: number) => state?.signals.find((s) => s.id === signalId)?.market ?? `market ${marketId}`;
  return (
    <section className="panel" aria-labelledby="vault-title">
      <header className="panel-head">
        <h2 id="vault-title" className="panel-title">
          Risk vault
        </h2>
        {v && (v.paused ? <Pill tone="danger">paused</Pill> : <Pill tone="ok">trading</Pill>)}
      </header>
      {!state ? (
        <p className="empty">Connecting to the desk…</p>
      ) : !v ? (
        <p className="empty">No vault is configured on this desk.</p>
      ) : (
        <>
          <div className="vault-top">
            <div>
              <div className="big mono">{usd(v.navUsd, 3)}</div>
              <div className="faint small">NAV, valued at pool TWAP</div>
            </div>
            <div>
              <div className={`big mono ${v.pnlTodayUsd > 0 ? "tone-ok" : v.pnlTodayUsd < 0 ? "tone-danger" : ""}`}>{signedUsd(v.pnlTodayUsd)}</div>
              <div className="faint small">unrealised PnL</div>
            </div>
          </div>
          <table className="table">
            <thead>
              <tr>
                <th>asset</th>
                <th className="num">qty</th>
                <th className="num">cost</th>
                <th className="num">value</th>
                <th className="num">PnL</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>USDT</td>
                <td className="num mono">{v.usdtUsd.toFixed(3)}</td>
                <td className="num mono faint">—</td>
                <td className="num mono">{usd(v.usdtUsd, 3)}</td>
                <td className="num mono faint">—</td>
              </tr>
              {v.positions.map((p) => (
                <tr key={p.symbol}>
                  <td>{p.symbol}</td>
                  <td className="num mono">{p.qty.toFixed(4)}</td>
                  <td className="num mono">{usd(p.costUsd, 3)}</td>
                  <td className="num mono">{usd(p.valueUsd, 3)}</td>
                  <td className={`num mono ${p.pnlUsd > 0 ? "tone-ok" : p.pnlUsd < 0 ? "tone-danger" : ""}`}>{signedUsd(p.pnlUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3 className="sub-title">Limits enforced by the vault contract</h3>
          <dl className="kv kv-tight">
            <div>
              <dt>max per trade</dt>
              <dd className="mono">{usd(v.risk.maxTradeUsd)}</dd>
            </div>
            <div>
              <dt>max exposure</dt>
              <dd className="mono">{bpsPct(v.risk.maxExposureBps, 0)} of NAV</dd>
            </div>
            <div>
              <dt>daily loss breaker</dt>
              <dd className="mono">{bpsPct(v.risk.maxDailyLossBps)}</dd>
            </div>
            <div>
              <dt>stop-loss</dt>
              <dd className="mono">{bpsPct(v.risk.stopLossBps)}</dd>
            </div>
            <div>
              <dt>max slippage vs TWAP</dt>
              <dd className="mono">{bpsPct(v.risk.maxSlippageBps)}</dd>
            </div>
            <div>
              <dt>min time between trades</dt>
              <dd className="mono">{humanDuration(v.risk.minSecondsBetweenTrades)}</dd>
            </div>
            <div>
              <dt>assets</dt>
              <dd className="mono">{v.risk.assets.join(" · ") || "none"}</dd>
            </div>
            <div>
              <dt>vault</dt>
              <dd>
                <AddressLink address={v.address} />
              </dd>
            </div>
          </dl>
          <h3 className="sub-title">Recent trades</h3>
          {state.trades.length === 0 ? (
            <p className="faint small">No trades yet.</p>
          ) : (
            <ul className="rows rows-tight">
              {state.trades.slice(0, 6).map((t) => (
                <li key={t.id} className="row">
                  <div className="row-main small">
                    <span className={`mono ${t.status === "filled" ? "tone-ok" : t.status === "refused" ? "tone-danger" : "faint"}`}>{t.status}</span> {t.side} {marketOf(t.signal_id, t.market_id)}{" "}
                    {t.signal_id !== null && (
                      <Link href={`/calls/${t.signal_id}`} className="mono faint">
                        #{t.signal_id}
                      </Link>
                    )}
                    <div className="faint">{explainRevert(t.reason)}</div>
                  </div>
                  <div className="row-side">
                    <TxLink tx={t.tx} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <ChainHealthLine />
        </>
      )}
    </section>
  );
}

/** Exit routes and reference feeds the trader reads before holding inventory (shown only when the desk serves it). */
function ChainHealthLine() {
  const [h, setH] = useState<ChainHealth | null>(null);
  useEffect(() => {
    let alive = true;
    let t: ReturnType<typeof setInterval> | undefined;
    const load = () =>
      getJson<ChainHealth>("/api/health/chain")
        .then((x) => alive && setH(x))
        .catch((e: unknown) => {
          // A desk without this endpoint: stop asking.
          if (e instanceof DeskError && e.status === 404 && t) clearInterval(t);
        });
    void load();
    t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  if (!h) return null;
  return (
    <>
      <h3 className="sub-title">Chain health</h3>
      <p className="small">{h.ccip.note}</p>
      <ul className="inline-list small">
        {h.ccip.lanes.map((l) => (
          <li key={l.name}>
            CCIP {l.name}: <span className="mono">{l.supported === null ? "unknown" : l.supported ? "open" : "closed"}</span>
          </li>
        ))}
        {h.feeds.map((f) => (
          <li key={f.pair}>
            APRO {f.pair}: <span className={`mono ${f.stale ? "tone-danger" : ""}`}>{f.price === null ? "—" : f.price.toFixed(f.price < 10 ? 5 : 2)}</span>
            {f.ageSec !== null && <span className="faint"> ({humanDuration(f.ageSec)} old)</span>}
          </li>
        ))}
      </ul>
    </>
  );
}
