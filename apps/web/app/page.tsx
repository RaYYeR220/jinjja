import { replaySummary } from "@/lib/replay";
import { Hero } from "./components/Hero";
import { HowItWorks } from "./components/landing/HowItWorks";
import { ReplayResult } from "./components/landing/ReplayResult";
import { LiveBook } from "./components/landing/LiveBook";
import { SellersGrid } from "./components/landing/SellersGrid";
import { ForAgents } from "./components/landing/ForAgents";
import { ProofLinks } from "./components/landing/ProofLinks";

export default function Landing() {
  const r = replaySummary();
  return (
    <>
      <Hero proof={{ hours: r.hours, calls: r.calls, tipRoomUsd: r.tipRoomUsd, jinjjaUsd: r.jinjjaUsd }} />
      <HowItWorks />
      <ReplayResult r={r} />
      <LiveBook />
      <SellersGrid />
      <ForAgents />
      <ProofLinks />
    </>
  );
}
