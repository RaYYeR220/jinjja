"use client";

import { short, usd } from "@/lib/format";
import type { Sale, Signal } from "@/lib/types";
import { useDeskNow } from "@/lib/useDesk";
import { SlashButton } from "./Actions";
import { Countdown } from "./Countdown";
import { TxLink } from "./Links";
import { Pill } from "./Verdict";

/** Where a sale stands: paid, recorded, and for wrong calls refunded, refused or slashed. */
export function saleStatus(s: Signal, x: Sale): { label: string; tone: "ok" | "danger" | "warn" | "neutral"; slashable: boolean } {
  if (x.slashTx) return { label: "slashed: buyer paid from the bond", tone: "danger", slashable: false };
  if (s.outcome !== "wrong") return { label: x.recordTx ? "recorded on chain" : x.status, tone: "neutral", slashable: false };
  if (x.refund.recordTx) return { label: "refunded through HSP", tone: "ok", slashable: false };
  if (x.refund.hspTx) return { label: "refund paid, being recorded", tone: "ok", slashable: false };
  const slashable = !!x.recordTx && x.saleIndex !== null;
  if (x.refund.refused) return { label: "seller refused the refund", tone: "danger", slashable };
  return { label: x.refund.status ? `refund ${x.refund.status}` : "refund owed", tone: "warn", slashable };
}

export function SaleRows({ s, compact }: { s: Signal; compact?: boolean }) {
  const now = useDeskNow();
  const deadline = s.refundDeadline;
  const slashOpen = deadline !== null && now !== null && now > deadline;
  if (!s.sales.length) return <p className="faint small">No sales.</p>;
  return (
    <ul className="sales">
      {s.sales.map((x) => {
        const st = saleStatus(s, x);
        return (
          <li key={x.id} className="sale">
            <div className="sale-line">
              <span className="mono small">sale {x.saleIndex ?? "—"}</span>
              <span className="mono small">{usd(x.amountUsd)}</span>
              {!compact && <span className="mono small faint" title={x.buyer}>buyer {short(x.buyer)}</span>}
              <Pill tone={st.tone}>{st.label}</Pill>
            </div>
            <div className="sale-links small">
              <span>
                <span className="faint">paid </span>
                <TxLink chain="hsp" tx={x.hspTx} />
              </span>
              <span>
                <span className="faint">recorded </span>
                <TxLink tx={x.recordTx} />
              </span>
              {(x.refund.hspTx || x.refund.recordTx) && (
                <span>
                  <span className="faint">refund </span>
                  <TxLink chain="hsp" tx={x.refund.hspTx} /> <TxLink tx={x.refund.recordTx} />
                </span>
              )}
              {x.slashTx && (
                <span>
                  <span className="faint">slash </span>
                  <TxLink tx={x.slashTx} />
                </span>
              )}
            </div>
            {st.slashable && deadline !== null && (
              <div className="sale-action small">
                {slashOpen ? (
                  <>
                    <SlashButton signalId={s.id} saleIndex={x.saleIndex as number} />
                    <span className="faint">No refund by the deadline: anyone may slash, and the bond pays the buyer 125% of the price.</span>
                  </>
                ) : (
                  <span>
                    <span className="faint">refund due within </span>
                    <Countdown to={deadline} />
                    <span className="faint"> · after that anyone can slash the bond</span>
                  </span>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
