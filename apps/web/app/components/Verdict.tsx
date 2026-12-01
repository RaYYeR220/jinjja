import type { ReactNode } from "react";
import type { Outcome } from "@/lib/types";

const LABEL: Record<Outcome, string> = { open: "open", right: "right", wrong: "wrong", void: "void" };

export function Verdict({ outcome }: { outcome: Outcome }) {
  return <span className={`pill pill-${outcome}`}>{LABEL[outcome]}</span>;
}

export function Pill({ tone = "neutral", children }: { tone?: "neutral" | "ok" | "danger" | "warn" | "accent"; children: ReactNode }) {
  return <span className={`pill pill-${tone}`}>{children}</span>;
}
