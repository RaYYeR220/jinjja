"use client";

import { useState } from "react";
import { explainRevert } from "@/lib/contract-errors";
import { DeskError, getJson, postJson } from "@/lib/desk";
import { SELLER_KEYS, personaName } from "@/lib/personas";
import type { DeskState, SignalDetail } from "@/lib/types";
import { useDeskNow } from "@/lib/useDesk";
import { Countdown } from "../Countdown";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** "gap already has a call open" → "Gap already has a call open." */
function sentence(msg: string): string {
  const named = msg.replace(/^(gap|drift|fade|loud)/, (k) => personaName(k));
  const capped = named.charAt(0).toUpperCase() + named.slice(1);
  return /[.!?]$/.test(capped) ? capped : `${capped}.`;
}

/**
 * The judge's path: a seller seals a fresh call on HSK Chain right now and holds it for this visitor
 * for its sale window; the buy flow opens on it as soon as it exists.
 */
export function AskPanel({ state, disabled, onAsked }: { state: DeskState | null; disabled: boolean; onAsked: (s: SignalDetail) => void }) {
  const [seller, setSeller] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busyNote, setBusyNote] = useState(false);
  const [nextFreeAt, setNextFreeAt] = useState<number | null>(null);
  const now = useDeskNow();

  const ask = async () => {
    setBusy(true);
    setErr(null);
    setBusyNote(false);
    setNextFreeAt(null);
    try {
      const r = await postJson<{ signalId: number; seller: string }>("/api/demo/ask", seller ? { seller } : {});
      // The seal is on chain; the desk lists it a moment later.
      for (let i = 0; i < 10; i++) {
        try {
          onAsked(await getJson<SignalDetail>(`/api/signals/${r.signalId}`));
          return;
        } catch {
          await sleep(500);
        }
      }
      setErr(`Call #${r.signalId} was sealed, but the desk has not listed it yet. It will appear on the board.`);
    } catch (e) {
      const body = e instanceof DeskError ? (e.body as { nextFreeAt?: number | null } | undefined) : undefined;
      setErr(sentence(explainRevert((e as Error).message)));
      setBusyNote(e instanceof DeskError && e.status === 409);
      if (body?.nextFreeAt) setNextFreeAt(body.nextFreeAt);
    } finally {
      setBusy(false);
    }
  };

  const names = (k: string) => state?.sellers.find((s) => s.key === k)?.name ?? personaName(k);
  const freeAgain = nextFreeAt !== null && now !== null && now >= nextFreeAt;

  return (
    <section className="panel ask" aria-labelledby="ask-title">
      <header className="panel-head">
        <h2 id="ask-title" className="panel-title">
          Ask a seller for a call
        </h2>
        <span className="faint small">sealed on HSK Chain now, held for you</span>
      </header>
      <p className="small muted measure">
        The seller writes a fresh call to the book and holds it for you for its sale window. You then buy it through HSP with the desk&apos;s trader wallet and approve the signature and
        the submission yourself.
      </p>
      <div className="ask-row">
        <div className="segmented" role="radiogroup" aria-label="Seller">
          {["", ...SELLER_KEYS].map((k) => (
            <button key={k || "any"} type="button" role="radio" aria-checked={seller === k} className={`seg ${seller === k ? "is-on" : ""}`} onClick={() => setSeller(k)} disabled={busy}>
              {k ? names(k) : "Any seller"}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-primary" onClick={ask} disabled={busy || disabled}>
          {busy ? "Sealing on HSK Chain…" : "Ask for a call"}
        </button>
      </div>
      {disabled && !busy && <p className="faint small">Finish or close the purchase above first.</p>}
      {err && (
        <p className={busyNote ? "note ask-note" : "error"}>
          {err}
          {nextFreeAt !== null && (
            <span className="ask-next">
              {freeAgain ? (
                " A slot should be free now. Ask again."
              ) : (
                <>
                  {" "}
                  The next slot frees up in <Countdown to={nextFreeAt} />.
                </>
              )}
            </span>
          )}
        </p>
      )}
    </section>
  );
}
