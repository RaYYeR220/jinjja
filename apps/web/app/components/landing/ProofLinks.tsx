"use client";

import Link from "next/link";
import { REPO_URL } from "@/lib/desk";
import { useDesk } from "@/lib/useDesk";
import { AddressLink } from "../Links";
import { Section } from "../Section";

export function ProofLinks() {
  const { state } = useDesk();
  return (
    <Section id="proof" eyebrow="Proof" title="Check it without us.">
      <ul className="proof-list">
        <li>
          <span className="proof-k">Book</span>
          <span className="proof-v">{state ? <AddressLink address={state.book} full /> : "—"}</span>
        </li>
        <li>
          <span className="proof-k">Risk vault</span>
          <span className="proof-v">{state?.vault ? <AddressLink address={state.vault} full /> : "—"}</span>
        </li>
        <li>
          <span className="proof-k">Chain</span>
          <span className="proof-v mono">{state ? state.chainId : "—"}</span>
        </li>
        <li>
          <span className="proof-k">HSP payments</span>
          <span className="proof-v">
            {state ? (
              <>
                <span className="mono">{state.hsp.network}</span>{" "}
                <a href={state.hsp.explorer} target="_blank" rel="noreferrer">
                  explorer
                </a>
              </>
            ) : (
              "—"
            )}
          </span>
        </li>
        <li>
          <span className="proof-k">Verify</span>
          <span className="proof-v">
            <span className="mono">scripts/verify-onchain.ts</span> rechecks every seal, sale, verdict, refund and slash from both chains, with no desk involved.
          </span>
        </li>
      </ul>
      <div className="row-links">
        <Link className="link-arrow" href="/proof">
          Addresses, verification and honest limits
        </Link>
        <a className="link-arrow" href={REPO_URL} target="_blank" rel="noreferrer">
          Source
        </a>
      </div>
    </Section>
  );
}
