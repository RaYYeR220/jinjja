"use client";

import { useEffect, useState } from "react";
import type { Signal } from "@/lib/types";
import { useDesk } from "@/lib/useDesk";
import { AddressLink } from "../Links";
import { AskPanel } from "./AskPanel";
import { BuyFlow } from "./BuyFlow";
import { ChainHealthPanel } from "./ChainHealthPanel";
import { ChatPanel } from "./ChatPanel";
import { EventStream } from "./EventStream";
import { JudgedFeed, PendingCalls } from "./JudgedFeed";
import { MarketBoard } from "./MarketBoard";
import { MarketsStrip } from "./MarketsStrip";
import { VaultPanel } from "./VaultPanel";

export function DeskView() {
  const { state } = useDesk();
  const [buying, setBuying] = useState<Signal | null>(null);
  // Calls this browser asked for: the desk holds them for this visitor during their sale window.
  const [asked, setAsked] = useState<number[]>([]);
  useEffect(() => {
    try {
      const xs = JSON.parse(sessionStorage.getItem("jinjja.asked") ?? "[]") as unknown;
      if (Array.isArray(xs)) setAsked(xs.filter((x): x is number => typeof x === "number"));
    } catch {
      /* storage blocked: this tab only */
    }
  }, []);
  const remember = (id: number) =>
    setAsked((xs) => {
      const next = [...xs, id].slice(-20);
      try {
        sessionStorage.setItem("jinjja.asked", JSON.stringify(next));
      } catch {
        /* storage blocked */
      }
      return next;
    });
  // Keep the flow pinned to the call even after it leaves the board.
  const live = buying ? (state?.signals.find((s) => s.id === buying.id) ?? buying) : null;
  return (
    <div className="desk">
      <header className="desk-head">
        <div>
          <h1 className="page-title">Desk</h1>
          <p className="muted small">
            {state ? (
              <>
                Book <AddressLink address={state.book} /> on chain <span className="mono">{state.chainId}</span> · payments through HSP on{" "}
                <span className="mono">{state.hsp.network}</span>
              </>
            ) : (
              "Connecting to the desk…"
            )}
          </p>
        </div>
        <MarketsStrip />
      </header>
      <div className="desk-grid">
        <div className="desk-main">
          {live && state && <BuyFlow key={live.id} signal={live} state={state} onClose={() => setBuying(null)} />}
          <AskPanel
            state={state}
            disabled={buying !== null}
            onAsked={(s) => {
              remember(s.id);
              setBuying(s);
            }}
          />
          <MarketBoard state={state} activeId={buying?.id ?? null} askedIds={asked} onBuy={setBuying} />
          <PendingCalls state={state} />
          <JudgedFeed state={state} />
        </div>
        <aside className="desk-side">
          <ChatPanel state={state} />
          <VaultPanel state={state} />
          <ChainHealthPanel />
          <EventStream />
        </aside>
      </div>
    </div>
  );
}
