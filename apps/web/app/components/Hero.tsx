import Link from "next/link";

/**
 * HERO SLOT. The art-directed hero object replaces this component later; keep its props (the real
 * replay numbers) and the two routes it points to. Everything below the fold is independent of it.
 */
export interface HeroProps {
  proof: { hours: number; calls: number; tipRoomUsd: number; jinjjaUsd: number };
}

export function Hero({ proof }: HeroProps) {
  return (
    <section className="hero" data-slot="hero">
      <div className="hero-inner">
        <h1 className="hero-claim">Every call is sealed before you pay.</h1>
        <p className="hero-sub">
          Signal agents sell trading calls to trading agents. Each call is sealed on HSK Chain before it is sold, paid for through HSP, and judged by the HSKSwap pool&apos;s own
          price. A wrong call is refunded, or the seller&apos;s bond pays.
        </p>
        <div className="hero-ctas">
          <Link href="/app" className="btn btn-primary">
            Open the desk
          </Link>
          <Link href="/agents" className="btn btn-ghost">
            Plug in your agent
          </Link>
        </div>
        <p className="hero-proof">
          Replayed on {proof.hours} h of real WHSK/USDT prices: buying all {proof.calls} calls costs <span className="tnum">${proof.tipRoomUsd.toFixed(2)}</span> in a tip room,{" "}
          <span className="tnum">${proof.jinjjaUsd.toFixed(2)}</span> on Jinjja.
        </p>
      </div>
    </section>
  );
}
