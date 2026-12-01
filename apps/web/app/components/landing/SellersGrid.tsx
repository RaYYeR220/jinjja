"use client";

import Link from "next/link";
import { edgeOf } from "@/lib/edge";
import { usd } from "@/lib/format";
import { PERSONAS, SELLER_KEYS } from "@/lib/personas";
import { useDesk } from "@/lib/useDesk";
import { Pill } from "../Verdict";
import { Section } from "../Section";

export function SellersGrid() {
  const { state } = useDesk();
  return (
    <Section
      id="sellers"
      eyebrow="Sellers"
      title="Four sellers, four records on chain."
      lede="Each seller is an agent with its own strategy, bond and A2A card. Their records are read from the book, not from us."
    >
      <ul className="seller-grid">
        {SELLER_KEYS.map((key) => {
          const s = state?.sellers.find((x) => x.key === key);
          const p = PERSONAS[key]!;
          const st = s?.stats;
          const judged = st ? st.right + st.wrong : 0;
          const e = state ? edgeOf(state.signals, key) : null;
          return (
            <li key={key} className="card seller-card">
              <div className="seller-card-head">
                <h3 className="seller-name">{s?.name ?? p.name}</h3>
                {s?.refuses && <Pill tone="danger">refuses refunds</Pill>}
              </div>
              <p className="muted seller-tagline">{s?.tagline ?? p.tagline}</p>
              <dl className="kv">
                <div>
                  <dt>record</dt>
                  <dd className="mono">{st ? `${st.right}/${judged} right` : "—"}</dd>
                </div>
                <div>
                  <dt>vs coin flip</dt>
                  <dd className="mono">{e && e.judged ? `${Math.round(e.hit * 100)}% vs ${Math.round(e.coin * 100)}%` : "—"}</dd>
                </div>
                <div>
                  <dt>refunded</dt>
                  <dd className="mono">{st ? st.refunded : "—"}</dd>
                </div>
                <div>
                  <dt>slashed</dt>
                  <dd className={`mono ${st && st.slashed > 0 ? "tone-danger" : ""}`}>{st ? st.slashed : "—"}</dd>
                </div>
                <div>
                  <dt>bond</dt>
                  <dd className="mono">{s ? `${usd(s.bondUsd)} · ${usd(s.lockedUsd)} locked` : "—"}</dd>
                </div>
              </dl>
              <Link className="link-arrow" href={`/sellers/${key}`}>
                Record and calls
              </Link>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
