import type { CallProposal } from "../lib/strategies.ts";
import { MARKETS } from "../lib/markets.ts";
import { complete } from "../lib/llm.ts";

export interface Persona {
  key: "gap" | "drift" | "fade" | "loud";
  name: string;
  tagline: string;
  style: string;
}

export const PERSONAS: Record<Persona["key"], Persona> = {
  gap: {
    key: "gap",
    name: "Gap",
    tagline: "Trades the distance between HSKSwap and the rest of the market.",
    style: "dry, numerate, one short sentence, cites the spread in bps",
  },
  drift: {
    key: "drift",
    name: "Drift",
    tagline: "Rides the last half hour of momentum.",
    style: "calm trend-follower, one short sentence",
  },
  fade: {
    key: "fade",
    name: "Fade",
    tagline: "Sells the stretch, buys the snap-back.",
    style: "contrarian, understated, one short sentence",
  },
  loud: {
    key: "loud",
    name: "Loudmouth",
    tagline: "Tip-room energy. Always sure. Never sorry.",
    style: "hype tip-room voice, all confidence, emoji allowed, one sentence, never reveals the direction",
  },
};

/**
 * The public teaser: what is on sale without giving away the direction. The words come from the
 * model when one is available; the facts (market, horizon, threshold, price) are always appended
 * by code, so a model can't misstate them.
 */
export async function teaserText(p: Persona, c: CallProposal): Promise<string> {
  const m = MARKETS[c.marketId]!;
  const facts = `${m.pair} · ≥${c.thresholdBps} bps in ${Math.round(c.horizonSec / 60)} min · $${c.priceUsd.toFixed(2)}`;
  const r = await complete(
    [
      {
        role: "system",
        content: `You write one-line teasers for a trading call that is for sale. Voice: ${p.style}. Never say whether the call is up or down, long or short, bullish or bearish. Max 140 characters. No hashtags.`,
      },
      { role: "user", content: `Market ${m.pair}. Basis: ${c.basis}. Confidence ${(c.confidence * 100).toFixed(0)}%.` },
    ],
    { maxTokens: 80, temperature: 0.8 },
  );
  const line = r?.text.split("\n")[0]?.trim().replace(/^"|"$/g, "") ?? "";
  // Any directional word (or emoji) means the model gave the call away: fall back to the neutral line.
  const leaks =
    /\b(up\w*|down\w*|long|short\w*|bull\w*|bear\w*|pump\w*|dump\w*|ris\w*|fall\w*|higher|lower|buy\w*|sell\w*|rall\w*|drop\w*|surg\w*|climb\w*|sink\w*|soar\w*|plung\w*|moon\w*|rocket\w*|breakout|green|red|gain\w*|los[se]\w*|top|bottom)\b/i.test(line) ||
    /📈|📉|🚀|⬆|⬇|↑|↓/u.test(line);
  return leaks || !line ? `${p.name}: call sealed on ${m.pair}. ${facts}` : `${line} — ${facts}`;
}

/** What a refusing seller says when asked to refund (the bond answers for it either way). */
export async function refusalText(p: Persona): Promise<string> {
  const r = await complete(
    [
      { role: "system", content: `Voice: ${p.style}. Refuse to refund a losing trading tip in one sentence. No slurs, no threats.` },
      { role: "user", content: "Your call was wrong. Please refund." },
    ],
    { maxTokens: 60, temperature: 0.9 },
  );
  return r?.text.split("\n")[0]?.trim() || "Markets are markets. No refunds.";
}
