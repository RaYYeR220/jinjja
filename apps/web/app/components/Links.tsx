"use client";

import { hskAddressUrl, hskTxUrl, hspTxUrl } from "@/lib/desk";
import { short } from "@/lib/format";
import { useDesk } from "@/lib/useDesk";

const FALLBACK_HSK = process.env.NEXT_PUBLIC_HSK_EXPLORER;

/** A transaction on HSK Chain (book, vault) or on the HSP payment network. */
export function TxLink({ tx, chain = "hsk", label }: { tx: string | null | undefined; chain?: "hsk" | "hsp"; label?: string }) {
  const { state } = useDesk();
  if (!tx) return <span className="faint">—</span>;
  const href = chain === "hsp" ? hspTxUrl(state?.hsp.explorer, tx) : hskTxUrl(state?.explorer ?? FALLBACK_HSK, tx);
  const text = label ?? short(tx, 8, 6);
  const title = `${chain === "hsp" ? `HSP payment network (${state?.hsp.network ?? "…"})` : "HSK Chain"} · ${tx}`;
  return href ? (
    <a className="mono txlink" href={href} target="_blank" rel="noreferrer" title={title}>
      {text}
      <span className="txlink-net">{chain === "hsp" ? "HSP" : "HSK"}</span>
    </a>
  ) : (
    <span className="mono" title={title}>
      {text}
    </span>
  );
}

export function AddressLink({ address, full }: { address: string | null | undefined; full?: boolean }) {
  const { state } = useDesk();
  if (!address) return <span className="faint">—</span>;
  const href = hskAddressUrl(state?.explorer ?? FALLBACK_HSK, address);
  const text = full ? address : short(address, 6, 4);
  return href ? (
    <a className="mono" href={href} target="_blank" rel="noreferrer" title={address}>
      {text}
    </a>
  ) : (
    <span className="mono">{text}</span>
  );
}
