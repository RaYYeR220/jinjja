"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { explainRevert } from "@/lib/contract-errors";
import { DeskError, getJson, postJson } from "@/lib/desk";
import { dirWord, short, usd } from "@/lib/format";
import type { Decision, DeskEvent, DeskState, PaymentState, Quote, Run, RunStep, Signal, Terms } from "@/lib/types";
import { useDesk } from "@/lib/useDesk";
import { TxLink } from "../Links";

type StageState = "done" | "active" | "input" | "pending" | "failed";

interface Stage {
  key: string;
  title: string;
  hint: string;
  state: StageState;
  at?: number;
  body?: ReactNode;
}

const SETTLED = ["payment-safe", "payment-finalized"];
/** For a visitor run only these refuse the purchase; every other policy check is a warning to the human approving. */
const HARD_CHECKS = ["window", "once"];
const step = <K extends RunStep["kind"]>(run: Run | null, k: K) => run?.steps.filter((s): s is Extract<RunStep, { kind: K }> => s.kind === k) ?? [];
const eqAddr = (a?: unknown, b?: unknown) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

export function BuyFlow({ signal, state, onClose }: { signal: Signal; state: DeskState; onClose: () => void }) {
  const { refresh, subscribe } = useDesk();
  const [decision, setDecision] = useState<Decision | null>(null);
  const [startErr, setStartErr] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [sending, setSending] = useState<"sign" | "submit" | null>(null);
  const [approveErr, setApproveErr] = useState<string | null>(null);
  const [trace, setTrace] = useState<DeskEvent[]>([]);
  const started = useRef(false);
  const root = useRef<HTMLElement>(null);
  const seller = state.sellers.find((x) => x.key === signal.seller);

  // Start the purchase once.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    root.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    postJson<{ runId: string; decision: Decision }>("/api/demo/buy", { signalId: signal.id })
      .then((r) => {
        setDecision(r.decision);
        setRunId(r.runId);
      })
      .catch((e: unknown) => {
        if (e instanceof DeskError && e.body && typeof e.body === "object" && "decision" in e.body) setDecision((e.body as { decision: Decision }).decision);
        setStartErr((e as Error).message);
      });
  }, [signal.id]);

  // Poll the run until it is done.
  const poll = useCallback(async () => {
    if (!runId) return;
    try {
      setRun(await getJson<Run>(`/api/demo/runs/${runId}`));
    } catch {
      /* transient: next tick retries */
    }
  }, [runId]);
  useEffect(() => {
    if (!runId || run?.done) return;
    void poll();
    const t = setInterval(() => void poll(), 900);
    return () => clearInterval(t);
  }, [runId, run?.done, poll]);
  useEffect(() => {
    if (run?.done) refresh();
  }, [run?.done, refresh]);

  // Every HSP gateway call made by the trader or this seller while the flow runs.
  useEffect(
    () =>
      subscribe((e) => {
        if (e.kind === "hsp" && (e.ref === "trader" || e.ref === signal.seller) && !run?.done) setTrace((t) => [...t, e]);
      }),
    [subscribe, signal.seller, run?.done],
  );

  const approve = async (ok: boolean) => {
    if (!runId || !run?.waiting) return;
    setSending(run.waiting);
    setApproveErr(null);
    try {
      await postJson(`/api/demo/runs/${runId}/approve`, { ok });
      await poll();
    } catch (e) {
      setApproveErr((e as Error).message);
    } finally {
      setSending(null);
    }
  };

  const stages = useMemo(() => buildStages(signal, state, run, decision, startErr), [signal, state, run, decision, startErr]);
  // Step and trace times are desk-clock milliseconds; measure them from the first thing the desk did.
  const base = Math.min(run?.steps[0]?.at ?? Infinity, trace[0]?.at ?? Infinity);
  const rel = (at?: number) => (at && Number.isFinite(base) ? `+${(Math.max(0, at - base) / 1000).toFixed(1)} s` : "");
  const finished = !!run?.done || !!startErr;
  const close = () => {
    // Walking away from a pending approval is a decline, said out loud rather than left to time out.
    if (runId && run?.waiting) void postJson(`/api/demo/runs/${runId}/approve`, { ok: false }).catch(() => undefined);
    onClose();
  };

  return (
    <section ref={root} className="panel flow" aria-labelledby="flow-title" aria-live="polite">
      <header className="panel-head">
        <div>
          <p className="eyebrow">Buying call #{signal.id}</p>
          <h2 id="flow-title" className="panel-title">
            {seller?.name ?? signal.seller} · {signal.market} · {usd(signal.priceUsd)}
          </h2>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={close}>
          {finished ? "Close" : run?.waiting ? "Decline and close" : "Close"}
        </button>
      </header>
      <p className="muted small measure">
        The desk&apos;s trader agent buys this call with its own wallet through HSP. You stand in for its owner: it asks you before it signs the payment and again before it submits it.
      </p>

      <ol className="flow-steps">
        {stages.map((st) => (
          <li key={st.key} className={`flow-step is-${st.state}`}>
            <span className="flow-mark" aria-hidden />
            <div className="flow-main">
              <div className="flow-line">
                <span className="flow-title">{st.title}</span>
                <span className="flow-hint mono faint">{st.hint}</span>
                {st.at && <span className="flow-at mono faint">{rel(st.at)}</span>}
              </div>
              {st.key === "approve-sign" && run?.waiting === "sign" && (
                <Approve label="Approve signing" sending={sending === "sign"} onApprove={() => approve(true)} onDecline={() => approve(false)} />
              )}
              {st.key === "approve-submit" && run?.waiting === "submit" && (
                <Approve label="Approve submission" sending={sending === "submit"} onApprove={() => approve(true)} onDecline={() => approve(false)} />
              )}
              {st.body && <div className="flow-body">{st.body}</div>}
            </div>
          </li>
        ))}
      </ol>
      {approveErr && <p className="error">Approval failed: {approveErr}</p>}

      {run?.done && !run.error && (
        <p className="flow-done">
          Bought, paid through HSP and checked against the seal.{" "}
          <Link className="link-arrow" href={`/calls/${signal.id}`}>
            Follow call #{signal.id}
          </Link>
        </p>
      )}

      <details className="trace" open={trace.length > 0 && !finished}>
        <summary>
          HSP gateway calls <span className="mono faint">({trace.length})</span>
        </summary>
        {trace.length === 0 ? (
          <p className="faint small">Calls to the HSP gateway appear here as they happen.</p>
        ) : (
          <ol className="trace-list">
            {trace.map((e) => (
              <li key={e.id} className={`mono small ${e.data.ok === false ? "tone-danger" : ""}`}>
                <span className="faint">{rel(e.at)}</span> {e.ref} → {String(e.data.tool)} <span className="faint">{e.data.ok === false ? `error ${String(e.data.error ?? "")}` : `${String(e.data.ms)} ms`}</span>
              </li>
            ))}
          </ol>
        )}
      </details>
    </section>
  );
}

function Approve({ label, sending, onApprove, onDecline }: { label: string; sending: boolean; onApprove: () => void; onDecline: () => void }) {
  return (
    <div className="approve">
      <button type="button" className="btn btn-primary" onClick={onApprove} disabled={sending}>
        {sending ? "Sending…" : label}
      </button>
      <button type="button" className="btn btn-ghost" onClick={onDecline} disabled={sending}>
        Decline
      </button>
    </div>
  );
}

function Checks({ items }: { items: { ok: boolean | null; label: string; detail: ReactNode; warn?: boolean }[] }) {
  return (
    <ul className="checks">
      {items.map((c) => (
        <li key={c.label} className={c.ok === null ? "" : c.ok ? "is-ok" : c.warn ? "is-warn" : "is-bad"}>
          <span className="check-mark mono" aria-label={c.ok === null ? "shown" : c.ok ? "pass" : c.warn ? "warning" : "fail"}>
            {c.ok === null ? "·" : c.ok ? "✓" : c.warn ? "!" : "✗"}
          </span>
          <span className="check-label">{c.label}</span>
          <span className="check-detail">{c.detail}</span>
        </li>
      ))}
    </ul>
  );
}

function Kv({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="kv kv-tight">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function buildStages(signal: Signal, state: DeskState, run: Run | null, decision: Decision | null, startErr: string | null): Stage[] {
  const terms = step(run, "terms").at(-1)?.terms as Terms | undefined;
  const termsAt = step(run, "terms").at(-1)?.at;
  const order = step(run, "order").at(-1);
  const quoteStep = step(run, "quote").at(-1);
  const quote = quoteStep?.quote as Quote | undefined;
  const signed = step(run, "signed").at(-1);
  const finalized = step(run, "finalized").at(-1);
  const submitted = step(run, "submitted").at(-1);
  const statuses = step(run, "status");
  const last = statuses.at(-1)?.state as PaymentState | undefined;
  const settled = !!last && SETTLED.includes(last.status);
  const settledAt = statuses.find((s) => SETTLED.includes(s.state.status))?.at;
  const reveal = step(run, "reveal").at(-1);
  const trade = step(run, "trade").at(-1);
  const seller = state.sellers.find((x) => x.key === signal.seller);
  const waiting = run?.waiting;

  const done: Record<string, boolean> = {
    policy: decision?.action === "buy",
    terms: !!terms,
    "terms-check": !!order,
    order: !!order,
    quote: !!quote,
    verify: waiting === "sign" || !!signed,
    "approve-sign": !!signed,
    signed: !!signed,
    finalized: !!finalized,
    "approve-submit": !!submitted,
    submitted: !!submitted,
    settle: settled,
    safe: settled,
    reveal: !!reveal,
    trade: !!trade,
  };

  const msg = (m: Record<string, unknown>) => m;
  const qm = msg((quote?.eip712?.message ?? {}) as Record<string, unknown>);
  const qd = msg((quote?.eip712?.domain ?? {}) as Record<string, unknown>);
  const recipient = (qm.to as string | undefined) ?? quote?.pay_to;
  const validBefore = Number(qm.validBefore ?? 0);
  const nowSec = Date.now() / 1000;

  const stages: Stage[] = [
    {
      key: "policy",
      title: "Owner policy",
      hint: "trader checks",
      state: "pending",
      body: decision ? (
        <>
          <Checks items={decision.checks.map((c) => ({ ok: c.ok, label: c.id, detail: c.detail, warn: !c.ok && !HARD_CHECKS.includes(c.id) }))} />
          {decision.action === "buy" && decision.checks.some((c) => !c.ok && !HARD_CHECKS.includes(c.id)) && (
            <p className="small tone-warn">
              The trader&apos;s own policy would skip this call on {decision.checks.filter((c) => !c.ok && !HARD_CHECKS.includes(c.id)).map((c) => c.id).join(", ")}. You are the human approving, so it goes ahead with these as warnings.
            </p>
          )}
          {decision.action !== "buy" && <p className="faint small">{decision.note}</p>}
        </>
      ) : undefined,
    },
    {
      key: "terms",
      title: "Payment terms from the seller",
      hint: "A2A jinjja.buy → jinjja.terms",
      state: "pending",
      at: termsAt,
      body: terms ? (
        <Kv
          rows={[
            ["pay to", <span key="p" className="mono break">{terms.payTo}</span>],
            ["price", <span key="pr" className="mono">{usd(terms.priceUsd)} {terms.network}</span>],
            ["HSP flow", <span key="f" className="mono">{short(terms.flowId, 8, 6)}</span>],
            ["payment request", <span key="r" className="mono">{short(terms.paymentRequestId, 10, 6)}</span>],
          ]}
        />
      ) : undefined,
    },
    {
      key: "terms-check",
      title: "Terms match what is sealed on chain",
      hint: "before any money moves",
      state: "pending",
      body: terms ? (
        <Checks
          items={[
            { ok: terms.commitHash.toLowerCase() === signal.commitHash.toLowerCase(), label: "seal", detail: <span className="mono">{short(terms.commitHash, 10, 8)} = sealed {short(signal.commitHash, 10, 8)}</span> },
            { ok: Math.abs(terms.priceUsd - signal.priceUsd) < 1e-9, label: "price", detail: <span className="mono">{usd(terms.priceUsd)} = sealed {usd(signal.priceUsd)}</span> },
            {
              ok: seller ? eqAddr(terms.payTo, seller.operator) : null,
              label: "pay to",
              detail: <span className="mono">{short(terms.payTo)} = seller&apos;s registered address {short(seller?.operator)}</span>,
            },
          ]}
        />
      ) : undefined,
    },
    { key: "order", title: "HSP order fetched", hint: "get_order", state: "pending", at: order?.at },
    {
      key: "quote",
      title: "HSP quote",
      hint: "prepare_payment",
      state: "pending",
      at: quoteStep?.at,
      body: quote ? (
        <Kv
          rows={[
            ["authorization", <span key="t" className="mono">{quote.eip712?.primaryType ?? "—"}</span>],
            ["amount (raw)", <span key="a" className="mono">{quote.token_total_raw}</span>],
            ["token", <span key="k" className="mono">{short(String(qd.verifyingContract ?? terms?.token ?? ""))} · chain {String(qd.chainId ?? "—")}</span>],
            ["expires", <span key="e" className="mono">{quote.quote_expires_at ?? "—"}</span>],
          ]}
        />
      ) : undefined,
    },
    {
      key: "verify",
      title: "Verify before sign",
      hint: "the quote pays exactly the terms",
      state: "pending",
      body: quote ? (
        <Checks
          items={[
            { ok: recipient ? eqAddr(recipient, terms?.payTo) : null, label: "recipient", detail: <span className="mono">{short(recipient)} = terms {short(terms?.payTo)}</span> },
            { ok: qm.value === undefined ? null : String(qm.value) === quote.token_total_raw, label: "signed value", detail: <span className="mono">{String(qm.value ?? "—")} = quote {quote.token_total_raw}</span> },
            { ok: qm.from === undefined ? null : true, label: "payer", detail: <span className="mono">{short(String(qm.from ?? "—"))} (trader wallet)</span> },
            {
              ok: validBefore ? validBefore - nowSec <= 3600 || !!signed : null,
              label: "expiry",
              detail: validBefore ? <span className="mono">authorization valid until {new Date(validBefore * 1000).toLocaleTimeString()}</span> : "—",
            },
          ]}
        />
      ) : undefined,
    },
    { key: "approve-sign", title: "Your approval to sign", hint: "human in the loop", state: "pending" },
    { key: "signed", title: "Signed", hint: "EIP-712, trader key", state: "pending", at: signed?.at, body: signed ? <span className="mono small">{short(signed.signature, 12, 8)}</span> : undefined },
    { key: "finalized", title: "Payment mandate finalized", hint: "finalize_payment", state: "pending", at: finalized?.at },
    { key: "approve-submit", title: "Your approval to submit", hint: "submit exactly once", state: "pending" },
    { key: "submitted", title: "Submitted to HSP", hint: "submit_payment", state: "pending", at: submitted?.at },
    {
      key: "settle",
      title: "Waiting for settlement",
      hint: "query_payment",
      state: "pending",
      at: statuses[0]?.at,
      body: statuses.length ? (
        <p className="mono small status-trail">
          {statuses.map((s, i) => (
            <span key={i}>
              {i > 0 && <span className="faint"> → </span>}
              {s.state.status}
            </span>
          ))}
        </p>
      ) : undefined,
    },
    {
      key: "safe",
      title: "Payment safe",
      hint: "on the HSP payment network",
      state: "pending",
      at: settledAt,
      body:
        settled && last ? (
          <Kv
            rows={[
              ["status", <span key="s" className="mono">{last.status}</span>],
              ["attribution verified", <span key="v" className="mono">{String(last.attributionVerified)}</span>],
              ["HSP tx", <TxLink key="t" chain="hsp" tx={last.txHash ?? run?.result?.hspTx} />],
            ]}
          />
        ) : undefined,
    },
    {
      key: "reveal",
      title: "Reveal checked against the seal",
      hint: "A2A jinjja.paid → jinjja.reveal",
      state: "pending",
      at: reveal?.at,
      body: reveal ? (
        <Checks
          items={[
            {
              ok: reveal.sealed,
              label: "seal",
              detail: (
                <>
                  direction <strong>{dirWord(reveal.direction)}</strong>; keccak256(chain, book, seller, market, direction, salt) {reveal.sealed ? "matches" : "does not match"} the seal
                </>
              ),
            },
          ]}
        />
      ) : undefined,
    },
    {
      key: "trade",
      title: "Vault trade",
      hint: "inside the on-chain risk limits",
      state: "pending",
      at: trade?.at,
      body: trade ? (
        <Kv
          rows={[
            ["result", <span key="s" className={`mono ${trade.status === "filled" ? "tone-ok" : trade.status === "refused" ? "tone-danger" : ""}`}>{trade.status}</span>],
            ["why", <span key="r">{explainRevert(trade.reason)}</span>],
            ["tx", <TxLink key="t" tx={trade.tx} />],
          ]}
        />
      ) : undefined,
    },
  ];

  // Mark done / active / waiting-for-you / failed.
  const rawError = run?.error ?? startErr ?? undefined;
  const error = rawError ? explainRevert(rawError) : undefined;
  let firstOpen = stages.findIndex((s) => !done[s.key]);
  if (firstOpen === -1) firstOpen = stages.length;
  stages.forEach((s, i) => {
    if (done[s.key]) s.state = "done";
    else if (i === firstOpen) {
      if (error) {
        s.state = "failed";
        s.body = (
          <>
            {s.body}
            <p className="error">{error}</p>
          </>
        );
      } else if ((s.key === "approve-sign" && waiting === "sign") || (s.key === "approve-submit" && waiting === "submit")) s.state = "input";
      else if (run?.done) s.state = "pending";
      else s.state = "active";
    }
  });
  return stages;
}

