"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DESK_URL, getJson } from "./desk";
import type { DeskEvent, DeskState, SignalDetail } from "./types";

interface DeskContext {
  state: DeskState | null;
  /** Last error talking to the desk (cleared on the next success). */
  error: string | null;
  refresh: () => void;
  /** SSE timeline, newest first. */
  events: DeskEvent[];
  /** True while the SSE stream is open. */
  live: boolean;
  /** Desk (chain) clock minus this browser's clock, in seconds. */
  skewSec: number;
  subscribe: (fn: (e: DeskEvent) => void) => () => void;
}

const Ctx = createContext<DeskContext | null>(null);

const MAX_EVENTS = 400;
const POLL_MS = 6000;

export function DeskProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<DeskState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<DeskEvent[]>([]);
  const [live, setLive] = useState(false);
  const [skewSec, setSkew] = useState(0);
  const listeners = useRef(new Set<(e: DeskEvent) => void>());
  const inflight = useRef(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skewDone = useRef(false);

  const load = useCallback(async () => {
    if (inflight.current) return;
    inflight.current = true;
    try {
      const s = await getJson<DeskState>("/api/state");
      setState(s);
      setError(null);
    } catch (e) {
      setError((e as Error).message || "unreachable");
    } finally {
      inflight.current = false;
    }
  }, []);

  const refresh = useCallback(() => {
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => void load(), 500);
  }, [load]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  /* The desk runs on chain time; derive its offset from the newest call's seal (committedAt vs the
     wall-clock time the desk logged the seal). Ignore offsets that are only confirmation latency. */
  const applySkew = useCallback((committedAt: number, loggedAtMs: number) => {
    const s = committedAt - Math.floor(loggedAtMs / 1000);
    setSkew(Math.abs(s) >= 10 ? s : 0);
  }, []);

  useEffect(() => {
    if (!state || skewDone.current || !state.signals.length) return;
    skewDone.current = true;
    const newest = state.signals[0]!;
    getJson<SignalDetail>(`/api/signals/${newest.id}`)
      .then((d) => {
        const sealed = d.events.find((e) => e.kind === "sealed");
        if (sealed) applySkew(d.committedAt, sealed.at);
      })
      .catch(() => undefined);
  }, [state, applySkew]);

  useEffect(() => {
    let es: EventSource | null = null;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const open = () => {
      es = new EventSource(`${DESK_URL}/api/events`);
      es.onopen = () => setLive(true);
      es.onerror = () => {
        setLive(false);
        if (es && es.readyState === EventSource.CLOSED && !closed) retry = setTimeout(open, 5000);
      };
      es.onmessage = (m) => {
        let e: DeskEvent;
        try {
          e = JSON.parse(m.data) as DeskEvent;
        } catch {
          return;
        }
        setEvents((prev) => (prev.some((x) => x.id === e.id) ? prev : [e, ...prev].sort((a, b) => b.id - a.id).slice(0, MAX_EVENTS)));
        for (const l of listeners.current) l(e);
        if (e.kind !== "hsp") refresh();
      };
    };
    open();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      es?.close();
    };
  }, [refresh]);

  // A fresh seal seen live re-calibrates the clock.
  useEffect(() => {
    const sealed = events.find((e) => e.kind === "sealed");
    if (!sealed || !state) return;
    const sig = state.signals.find((s) => String(s.id) === sealed.ref);
    if (sig) applySkew(sig.committedAt, sealed.at);
  }, [events, state, applySkew]);

  const subscribe = useCallback((fn: (e: DeskEvent) => void) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);

  const value = useMemo(() => ({ state, error, refresh, events, live, skewSec, subscribe }), [state, error, refresh, events, live, skewSec, subscribe]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDesk(): DeskContext {
  const c = useContext(Ctx);
  if (!c) throw new Error("useDesk outside DeskProvider");
  return c;
}

/** Desk-clock seconds, ticking. `null` until mounted (keeps server and client markup equal). */
export function useDeskNow(tickMs = 1000): number | null {
  const { skewSec } = useDesk();
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const f = () => setNow(Date.now() / 1000 + skewSec);
    f();
    const t = setInterval(f, tickMs);
    return () => clearInterval(t);
  }, [skewSec, tickMs]);
  return now;
}

/** One call with its events, refreshed whenever the desk logs something about it. */
export function useSignal(id: number) {
  const { subscribe } = useDesk();
  const [data, setData] = useState<SignalDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await getJson<SignalDetail>(`/api/signals/${id}`));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    const off = subscribe((e) => {
      if (e.ref === String(id)) void load();
    });
    return () => {
      clearInterval(t);
      off();
    };
  }, [id, load, subscribe]);
  return { data, error, reload: load };
}
