"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { postJson } from "@/lib/desk";
import type { ChatReply, DeskState } from "@/lib/types";
import { useDesk } from "@/lib/useDesk";
import { TxLink } from "../Links";

interface Msg {
  id: number;
  who: "you" | "trader";
  text: string;
  by?: string;
  error?: boolean;
}

/** Replace 32-byte hashes in a reply with explorer links. */
function linkify(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /0x[0-9a-fA-F]{64}/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out.push(text.slice(last, m.index));
    out.push(<TxLink key={m.index} tx={m[0]} />);
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

export function ChatPanel({ state }: { state: DeskState | null }) {
  const { refresh } = useDesk();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const seq = useRef(0);

  // Only a call that was actually paid for through HSP counts as bought.
  const lastBuy = state?.signals.find((s) => s.sales.some((x) => x.status === "payment-safe" || x.status === "payment-finalized"))?.id;
  const suggestions = ["how are my positions?", "go low risk", "max $0.3 per trade", "only HSK", lastBuy ? `why did you buy #${lastBuy}?` : "why did you skip the last call?", "who is the best seller?"];

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" });
  }, [msgs]);

  const send = async (message: string) => {
    const m = message.trim();
    if (!m || busy) return;
    setText("");
    setBusy(true);
    setMsgs((x) => [...x, { id: ++seq.current, who: "you", text: m }]);
    try {
      const r = await postJson<ChatReply>("/api/chat", { message: m });
      setMsgs((x) => [...x, { id: ++seq.current, who: "trader", text: r.reply, by: r.intent.intent }]);
      if (["set_risk", "pause", "resume"].includes(r.intent.intent)) refresh();
    } catch (e) {
      setMsgs((x) => [...x, { id: ++seq.current, who: "trader", text: (e as Error).message, error: true }]);
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(text);
  };

  return (
    <section className="panel chat" aria-labelledby="chat-title">
      <header className="panel-head">
        <h2 id="chat-title" className="panel-title">
          Talk to the trader
        </h2>
        <span className="faint small">risk changes are vault transactions</span>
      </header>
      <ol className="chat-log" ref={list}>
        {msgs.length === 0 && <li className="faint small chat-empty">Ask about positions, sellers or any decision, or change how it trades.</li>}
        {msgs.map((m) => (
          <li key={m.id} className={`chat-msg chat-${m.who} ${m.error ? "is-error" : ""}`}>
            <span className="chat-who faint small">{m.who === "you" ? "you" : "trader"}</span>
            <p className="chat-text">{m.who === "trader" ? linkify(m.text) : m.text}</p>
            {m.by && <span className="mono faint chat-by">{m.by}</span>}
          </li>
        ))}
        {busy && <li className="faint small">thinking…</li>}
      </ol>
      <div className="chips" role="list">
        {suggestions.map((s) => (
          <button key={s} type="button" role="listitem" className="chip" onClick={() => void send(s)} disabled={busy}>
            {s}
          </button>
        ))}
      </div>
      <form className="chat-form" onSubmit={onSubmit}>
        <label htmlFor="chat-input" className="sr-only">
          Message to the trader
        </label>
        <input id="chat-input" className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. stop-loss 2%" maxLength={600} autoComplete="off" />
        <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>
          Send
        </button>
      </form>
    </section>
  );
}
