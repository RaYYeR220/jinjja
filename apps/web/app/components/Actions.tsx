"use client";

import { useState } from "react";
import { explainRevert } from "@/lib/contract-errors";
import { postJson } from "@/lib/desk";
import { useDesk } from "@/lib/useDesk";
import { TxLink } from "./Links";

const OUTCOMES = ["open", "right", "wrong", "void"];

/** Anyone may judge a due call; the desk pays the gas. */
export function ResolveButton({ signalId }: { signalId: number }) {
  const { refresh } = useDesk();
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ tx: string | null; outcome: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      setRes(await postJson<{ tx: string | null; outcome: number }>("/api/demo/resolve", { signalId }));
      refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="action">
      <button type="button" className="btn btn-sm btn-primary" onClick={go} disabled={busy || !!res}>
        {busy ? "Judging…" : res ? "Judged" : "Resolve"}
      </button>
      {res && (
        <span className="small">
          {OUTCOMES[res.outcome] ?? res.outcome}
          {res.tx ? (
            <>
              {" "}
              <TxLink tx={res.tx} label="verdict tx" />
            </>
          ) : (
            <span className="faint"> (already judged on chain)</span>
          )}
        </span>
      )}
      {err && <span className="error small">The book refused: {explainRevert(err)}</span>}
    </span>
  );
}

/** Anyone may slash an unrefunded wrong sale once its refund deadline has passed. */
export function SlashButton({ signalId, saleIndex }: { signalId: number; saleIndex: number }) {
  const { refresh } = useDesk();
  const [busy, setBusy] = useState(false);
  const [tx, setTx] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await postJson<{ tx: string }>("/api/demo/slash", { signalId, saleIndex });
      setTx(r.tx);
      refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="action">
      <button type="button" className="btn btn-sm btn-danger" onClick={go} disabled={busy || !!tx}>
        {busy ? "Slashing…" : tx ? "Slashed" : "Slash bond"}
      </button>
      {tx && <TxLink tx={tx} label="slash tx" />}
      {err && <span className="error small">The book refused: {explainRevert(err)}</span>}
    </span>
  );
}
