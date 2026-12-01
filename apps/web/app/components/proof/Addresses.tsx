"use client";

import { useEffect, useState } from "react";
import { hskAddressUrl } from "@/lib/desk";
import { mcpCallJson } from "@/lib/mcp";
import { useDesk } from "@/lib/useDesk";

const ENV = {
  chainId: process.env.NEXT_PUBLIC_CHAIN_ID,
  book: process.env.NEXT_PUBLIC_BOOK_ADDRESS,
  vault: process.env.NEXT_PUBLIC_VAULT_ADDRESS,
  identity: process.env.NEXT_PUBLIC_IDENTITY_REGISTRY,
  reputation: process.env.NEXT_PUBLIC_REPUTATION_REGISTRY,
  explorer: process.env.NEXT_PUBLIC_HSK_EXPLORER,
};

function Row({ k, v, source, explorer }: { k: string; v: string | null | undefined; source: string; explorer?: string }) {
  const href = v && explorer && v.startsWith("0x") ? hskAddressUrl(explorer, v) : undefined;
  return (
    <li>
      <span className="proof-k">{k}</span>
      <span className="proof-v">
        {!v ? (
          <span className="faint">not published yet</span>
        ) : href ? (
          <a className="mono break" href={href} target="_blank" rel="noreferrer">
            {v}
          </a>
        ) : (
          <span className="mono break">{v}</span>
        )}
        {v && <span className="faint small"> · {source}</span>}
      </span>
    </li>
  );
}

export function Addresses() {
  const { state } = useDesk();
  const [pools, setPools] = useState<{ id: number; pair: string; pool: string }[] | null>(null);
  useEffect(() => {
    mcpCallJson<{ id: number; pair: string; pool: string }[]>("markets")
      .then(setPools)
      .catch(() => undefined);
  }, []);
  const explorer = ENV.explorer || state?.explorer;
  const chainId = ENV.chainId ?? (state ? String(state.chainId) : undefined);
  const pick = (env: string | undefined, desk: string | null | undefined) => (env ? { v: env, source: "configured" } : desk ? { v: desk, source: "reported by the desk" } : { v: undefined, source: "" });
  const book = pick(ENV.book, state?.book);
  const vault = pick(ENV.vault, state?.vault);
  const forked = state && state.chainId !== 177;
  return (
    <>
      {forked && (
        <p className="note">
          The desk this page is connected to reports chain <span className="mono">{state.chainId}</span>, not HSK Chain mainnet (177). Its addresses and transactions live on that chain; the explorer
          links below only resolve for mainnet.
        </p>
      )}
      <ul className="proof-list">
        <Row k="Chain id" v={chainId} source={ENV.chainId ? "configured" : "reported by the desk"} />
        <Row k="JinjjaBook" v={book.v} source={book.source} explorer={explorer} />
        <Row k="JinjjaVault (demo)" v={vault.v} source={vault.source} explorer={explorer} />
        <Row k="ERC-8004 Identity" v={ENV.identity} source="configured" explorer={explorer} />
        <Row k="ERC-8004 Reputation" v={ENV.reputation} source="configured" explorer={explorer} />
        <Row k="HSP payment network" v={state ? `${state.hsp.network} · ${state.hsp.explorer}` : undefined} source="reported by the desk" />
        {(pools ?? []).map((p) => (
          <Row key={p.id} k={`HSKSwap ${p.pair}`} v={p.pool} source="from the MCP markets tool" explorer={explorer} />
        ))}
      </ul>
      {state && (
        <>
          <h3 className="sub-title">Seller operators</h3>
          <ul className="proof-list">
            {state.sellers.map((s) => (
              <Row key={s.key} k={s.name} v={s.operator} source="registered in the book" explorer={explorer} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}
