"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { loadFieldData, loadSwaps, type FieldSource } from "@/lib/hero-data";
import type { FieldCall, PoolField as PoolFieldType } from "@/lib/pool-field";
import "./hero.css";

const LABEL: Record<FieldSource, string> = {
  live: "Live HSKSwap pool depth and real swaps from HSK mainnet, with calls the book has judged",
  "live-pools": "Live HSKSwap pool depth and real swaps from HSK mainnet, with sample calls judged on real pool prices",
  sample: "Pool depth and a sample call, replayed on real HSK mainnet pool data",
};

/**
 * The landing hero (v05-final): the claim, and the pool field that judges calls. PoolField runs on
 * live pools from the desk when it answers, and on the finalised sample otherwise; a sample call
 * always says so on its tag.
 */
export function Hero() {
  const band = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLElement>(null);
  const ceiling = useRef<HTMLParagraphElement>(null);
  const sampleTag = useRef<HTMLSpanElement>(null);
  const field = useRef<PoolFieldType | null>(null);
  const firstCall = useRef<FieldCall | null>(null);
  const [ready, setReady] = useState(false);
  const [source, setSource] = useState<FieldSource>("sample");

  useEffect(() => {
    let alive = true;
    let poll: ReturnType<typeof setInterval> | undefined;
    const raf = requestAnimationFrame(() => requestAnimationFrame(() => alive && setReady(true)));
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Fonts change the tag's size, so lay the field out once they are in.
    const fonts = document.fonts?.ready ? Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 600))]) : Promise.resolve();

    void Promise.all([import("@/lib/pool-field"), loadFieldData(), fonts]).then(([mod, { data, source: src }]) => {
      if (!alive || !band.current || !canvas.current || !overlay.current || !dock.current) return;
      setSource(src);
      const tag = new mod.CallTag(dock.current);
      let shownId = "";
      firstCall.current = data.calls.find((c) => c.id === data.heroSequence[0]) ?? data.calls[0] ?? null;
      field.current = new mod.PoolField({
        canvas: canvas.current,
        band: band.current,
        dock: dock.current,
        overlay: overlay.current,
        ceiling: ceiling.current,
        data,
        sequence: data.heroSequence,
        reducedMotion: reduce,
        onState: (s) => {
          tag.render(s);
          if (s.call.id !== shownId && sampleTag.current) {
            shownId = s.call.id;
            sampleTag.current.hidden = !s.call.sample;
            dock.current?.setAttribute("aria-label", s.call.sample ? "Sample call" : `Call judged by the book: ${s.call.seller}, ${s.call.market}`);
          }
        },
      });
      // Real swaps keep arriving: each new one becomes an event in its pool.
      if (src !== "sample") {
        const seen = new Set(data.pools.flatMap((p) => p.swaps.map((x) => x.tx)));
        poll = setInterval(async () => {
          const pools = await loadSwaps();
          if (!pools || !field.current) return;
          for (const p of pools)
            for (const s of p.swaps)
              if (!seen.has(s.tx)) {
                seen.add(s.tx);
                field.current.addSwap(p.pair, s);
              }
        }, 45_000);
      }
    });

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      if (poll) clearInterval(poll);
      field.current?.destroy();
      field.current = null;
    };
  }, []);

  const replay = (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    const f = field.current;
    if (f && firstCall.current) f.playCall(firstCall.current);
    const b = band.current;
    if (!b) return;
    const r = b.getBoundingClientRect();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (r.top < 0 || r.bottom > window.innerHeight) b.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
  };

  return (
    <section className="hero" id="top" data-slot="hero" data-anim={ready ? "ready" : "pre"}>
      <nav className="h-nav h-wrap in" aria-label="Main">
        <Link className="h-brand" href="/" aria-label="Jinjja home">
          Jinjja <small lang="ko">진짜</small>
        </Link>
        <div className="h-links">
          <a href="#how">How a call is judged</a>
          <a href="#sellers">Sellers</a>
          <a href="#agents">For agents</a>
        </div>
        <Link className="h-pill" href="/app">
          Open the app
        </Link>
      </nav>

      <div className="h-copy h-wrap">
        <h1 className="in d1">The pool decides who was right.</h1>
        <p className="h-sub in d2" ref={ceiling}>
          Every call is judged by the HSKSwap pool&apos;s own <span className="nw">time-weighted</span> price, built from trades like these. Wrong calls are refunded through HSP or paid
          from the seller&apos;s bond.
        </p>
        <div className="h-ctas in d3">
          <Link className="h-btn" href="/app">
            See today&apos;s calls
          </Link>
          <a className="h-lnk" href="#how" onClick={replay}>
            <span className="play" aria-hidden="true">
              <svg viewBox="0 0 10 10">
                <path d="M2.6 1.6v6.8L8.4 5z" />
              </svg>
            </span>
            <span className="t-long">Watch the pool judge a call</span>
            <span className="t-short">Watch a call get judged</span>
          </a>
        </div>
        <p className="h-proof in d3">Bonds, verdicts and slashes on HSK mainnet. Payments and refunds through HSP&apos;s test network.</p>
      </div>

      <section className="h-band h-wrap in d4" ref={band} aria-label={LABEL[source]}>
        <canvas className="h-field" ref={canvas} aria-hidden="true" />
        <div className="pf-ov" ref={overlay} />

        <article className="h-call" ref={dock} data-outcome="right" data-phase="kept" aria-live="polite" aria-label="Sample call">
          <div className="c-body">
            <div className="c-head">
              <span className="c-seller" data-f="seller">
                Gap
              </span>
              <span className="c-rail" data-phase="kept" aria-hidden="true">
                <i className="c-line" />
                <svg className="c-clock" viewBox="0 0 17 17">
                  <circle cx="8.5" cy="8.5" r="6" />
                </svg>
                <i className="c-node c-node-s" />
                <i className="c-node c-node-b" />
                <span className="c-track">
                  <i className="c-pulse" />
                </span>
              </span>
              <span className="c-you">you</span>
            </div>
            <p className="c-terms">
              <span data-f="market">WHSK/USDT</span>
              <span data-f="terms">≥ 40 bps in 30 min · $0.10</span>
              <span className="c-sample" ref={sampleTag}>
                sample call
              </span>
            </p>
            <div className="c-seal" data-state="open">
              <span className="c-open">
                <svg className="i" data-f="dir-icon" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="M6 10.2V2M2.6 5.3 6 1.9l3.4 3.4" />
                </svg>
                <b data-f="dir">Up</b>
                <span className="c-match">
                  matches the seal{" "}
                  <svg className="i" viewBox="0 0 12 12" aria-hidden="true">
                    <path d="m2.4 6.3 2.4 2.4 4.8-5.2" />
                  </svg>
                </span>
              </span>
              <span className="c-hatch" style={{ clipPath: "inset(0 0 0 100%)" }}>
                <svg className="i" viewBox="0 0 12 12" aria-hidden="true">
                  <rect x="2.4" y="5.4" width="7.2" height="5" rx="1.2" />
                  <path d="M4 5.4V4a2 2 0 0 1 4 0v1.4" />
                </svg>
                <span className="lbl">Sealed</span>
                <span className="num" data-f="hash">
                  0xbdae2c…28e3
                </span>
              </span>
            </div>
            <ol className="c-steps" aria-label="Steps">
              <li className="done">sealed</li>
              <li className="done">bought</li>
              <li className="done">revealed</li>
              <li className="done">judged</li>
              <li className="done">settled</li>
            </ol>
            <p className="c-status" data-f="status">
              <b className="c-mv">+62.5 bps</b> Right. Gap keeps <span className="num">$0.10</span>, bond unlocks
            </p>
          </div>
        </article>
      </section>
    </section>
  );
}
