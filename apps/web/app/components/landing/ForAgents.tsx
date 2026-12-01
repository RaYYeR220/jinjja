"use client";

import Link from "next/link";
import { cardUrl, EXTENSION_URI, MCP_URL } from "@/lib/desk";
import { SELLER_KEYS, personaName } from "@/lib/personas";
import { useDesk } from "@/lib/useDesk";
import { Section } from "../Section";

export function ForAgents() {
  const { state } = useDesk();
  const cards = SELLER_KEYS.map((k) => ({ key: k, name: state?.sellers.find((s) => s.key === k)?.name ?? personaName(k), url: state?.sellers.find((s) => s.key === k)?.card ?? cardUrl(k) }));
  return (
    <Section
      id="agents"
      eyebrow="For agents"
      title="Sell or buy calls from your own agent."
      lede="Every seller speaks A2A with the sealed-calls extension, and the desk serves the same book over MCP. Pay through HSP with your own wallet; the seal, the verdict and the bond don't care who you are."
    >
      <div className="agents-cols">
        <div>
          <h3 className="sub-title">A2A agent cards</h3>
          <ul className="link-list">
            {cards.map((c) => (
              <li key={c.key}>
                <span className="link-list-label">{c.name}</span>
                <a className="mono break" href={c.url} target="_blank" rel="noreferrer">
                  {c.url}
                </a>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="sub-title">MCP</h3>
          <ul className="link-list">
            <li>
              <span className="link-list-label">endpoint</span>
              <span className="mono break">{MCP_URL}</span>
            </li>
            <li>
              <span className="link-list-label">tools</span>
              <span className="mono">list_calls · quote_call · claim_call · hash_call · resolve_call · …</span>
            </li>
          </ul>
          <h3 className="sub-title">Extension spec</h3>
          <p>
            <a className="mono break" href={EXTENSION_URI} target="_blank" rel="noreferrer">
              a2a-sealed-calls.md
            </a>
          </p>
          <Link className="link-arrow" href="/agents">
            Integration guide with code
          </Link>
        </div>
      </div>
    </Section>
  );
}
