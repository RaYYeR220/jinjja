import type { CSSProperties } from "react";
import { personaName } from "@/lib/personas";
import type { ReplaySummary } from "@/lib/replay";
import { Section } from "../Section";

const pts = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : "±"}${Math.abs(x * 100).toFixed(1)} pts`;
const utc = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const vars = (v: Record<string, string>) => v as CSSProperties;

export function ReplayResult({ r }: { r: ReplaySummary }) {
  const maxRate = Math.max(...r.sellers.flatMap((s) => [s.hitRate, s.coinFlipHitRate]), 0.01);
  return (
    <Section
      id="replay"
      eyebrow="Replay on real prices"
      title={
        <>
          A tip room keeps <span className="tnum">${r.tipRoomUsd.toFixed(2)}</span>. Jinjja keeps <span className="tnum">${r.jinjjaUsd.toFixed(2)}</span>.
        </>
      }
      lede={`The four sellers' strategies, replayed on ${r.hours} hours of real WHSK/USDT prices and judged by the book's own rule. Buy every one of the ${r.calls} calls: a tip room charges for all of them. On Jinjja you keep paying only for the ${r.right} that were right; the other $${r.refundedUsd.toFixed(2)} comes back through HSP, or from the seller's bond.`}
    >
      <div className="replay-cost">
        <div className="replay-cost-row">
          <span className="replay-cost-label">Tip room</span>
          <span className="replay-track">
            <span className="replay-bar" style={vars({ "--w": "100%" })} />
          </span>
          <span className="mono replay-cost-val">${r.tipRoomUsd.toFixed(2)}</span>
        </div>
        <div className="replay-cost-row">
          <span className="replay-cost-label">Jinjja</span>
          <span className="replay-track">
            <span className="replay-bar replay-bar-accent" style={vars({ "--w": `${(r.jinjjaUsd / r.tipRoomUsd) * 100}%` })} />
          </span>
          <span className="mono replay-cost-val">${r.jinjjaUsd.toFixed(2)}</span>
        </div>
        <p className="faint small">
          {r.calls} calls · {r.right} right · {r.wrong} wrong · ${r.refundedUsd.toFixed(2)} refunded
        </p>
      </div>

      <h3 className="sub-title">Hit rate against a coin flip on the same windows</h3>
      <p className="muted small measure">
        A coin flip on the same window is right only when the price moved at least the threshold in its direction; the tick on each bar marks it. A seller has an edge only to the right of
        its tick.
      </p>
      <ul className="edge-list">
        {r.sellers.map((s) => {
          const e = s.hitRate - s.coinFlipHitRate;
          return (
            <li key={s.seller} className="edge-row">
              <div className="edge-name">
                <strong>{personaName(s.seller)}</strong>
                <span className="faint small">
                  {s.right}/{s.calls} right
                </span>
              </div>
              <div className="edge-track" aria-hidden>
                <span className="edge-fill" style={vars({ "--w": `${(s.hitRate / maxRate) * 100}%` })} />
                <span className="edge-coin" style={vars({ "--x": `${(s.coinFlipHitRate / maxRate) * 100}%` })} />
              </div>
              <div className="edge-nums mono small">
                <span>{(s.hitRate * 100).toFixed(1)}%</span>
                <span className="faint">coin {(s.coinFlipHitRate * 100).toFixed(1)}%</span>
                <span className={e > 0 ? "tone-ok" : e < 0 ? "tone-danger" : "faint"}>{pts(e)}</span>
              </div>
              <div className="edge-cost mono small" title="What a buyer of every call pays: tip room → Jinjja">
                <span>${s.buyerCostTipRoomUsd.toFixed(2)}</span>
                <span className="faint">→</span>
                <span className="tone-accent">${s.buyerCostJinjjaUsd.toFixed(2)}</span>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="footnote">
        Rule: {r.rule}. Pool <span className="mono break">{r.pool}</span> on chain {r.chainId}, {utc(r.from)} → {utc(r.to)} UTC. Strategy inputs from {r.reference}.
      </p>
    </Section>
  );
}
