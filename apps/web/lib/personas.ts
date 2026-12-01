/** Seller personas (mirrors apps/desk/src/agents/personas.ts). The live desk's values win when present. */
export const PERSONAS: Record<string, { name: string; tagline: string }> = {
  gap: { name: "Gap", tagline: "Trades the distance between HSKSwap and the rest of the market." },
  drift: { name: "Drift", tagline: "Rides the last half hour of momentum." },
  fade: { name: "Fade", tagline: "Sells the stretch, buys the snap-back." },
  loud: { name: "Loudmouth", tagline: "Tip-room energy. Always sure. Never sorry." },
};

export const SELLER_KEYS = ["gap", "drift", "fade", "loud"] as const;

export const personaName = (key: string) => PERSONAS[key]?.name ?? key;
