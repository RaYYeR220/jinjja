import { personaName } from "./personas";
import { explainRevert } from "./contract-errors";
import { dirWord } from "./format";

export interface EventLink {
  chain: "hsk" | "hsp";
  tx: string;
  label: string;
}

export interface Described {
  title: string;
  detail?: string;
  tone?: "ok" | "danger" | "warn" | "accent";
  links: EventLink[];
  /** Belongs to the HSP payment trace. */
  hsp?: boolean;
}

type D = Record<string, unknown>;
const s = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const n = (v: unknown) => (typeof v === "number" ? v : Number(v));
const who = (v: unknown) => personaName(s(v));

function tx(chain: "hsk" | "hsp", v: unknown, label: string): EventLink[] {
  return typeof v === "string" && v.startsWith("0x") ? [{ chain, tx: v, label }] : [];
}

/** Plain-language line for one desk event (SSE or stored). */
export function describe(kind: string, ref: string | null, data: D): Described {
  switch (kind) {
    case "hsp": {
      const ok = data.ok !== false;
      return {
        title: `${s(ref)} → ${s(data.tool)}`,
        detail: ok ? `${n(data.ms)} ms` : `error: ${s(data.error)}`,
        tone: ok ? undefined : "danger",
        links: [],
        hsp: true,
      };
    }
    case "sealed":
      return {
        title: `${who(data.seller)} sealed call #${s(ref)} on ${s(data.market)}`,
        detail: `≥${s(data.threshold)} bps in ${s(data.horizonMin)} min · $${n(data.price).toFixed(2)}`,
        tone: "accent",
        links: tx("hsk", data.tx, "seal"),
      };
    case "decision": {
      const buy = data.action === "buy";
      return { title: `Trader ${buy ? "buys" : "skips"} #${s(ref)}`, detail: s(data.note), tone: buy ? "ok" : undefined, links: [] };
    }
    case "terms":
      return { title: `${who(data.seller)} quoted HSP terms for #${s(ref)}`, detail: `$${n(data.priceUsd).toFixed(2)} to ${s(data.payTo).slice(0, 10)}…`, links: [] };
    case "paid":
      return { title: `${who(data.seller)} confirmed the payment with HSP`, detail: s(data.status), tone: "ok", links: tx("hsp", data.hspTx, "payment") };
    case "attested-sale":
      return { title: `Attestor signed the sale receipt for #${s(ref)}`, links: tx("hsp", data.hspTx, "payment") };
    case "reveal-checked":
      return {
        title: data.sealed ? `Reveal matches the seal: ${dirWord(n(data.direction) as 1 | -1)}` : "Reveal does not match the seal",
        tone: data.sealed ? "ok" : "danger",
        links: [],
      };
    case "bought":
      return { title: `Bought #${s(ref)} from ${who(data.seller)}${data.by === "visitor" ? " (visitor)" : ""}`, tone: "ok", links: tx("hsp", data.hspTx, "payment") };
    case "buy-failed":
      return { title: `Buy of #${s(ref)} failed`, detail: explainRevert(s(data.error)), tone: "danger", links: [] };
    case "sale-recorded":
      return { title: `Sale ${s(data.saleIndex)} of #${s(ref)} recorded on HSK Chain`, links: tx("hsk", data.tx, "record") };
    case "trade":
      return { title: `Vault ${s(data.status)}`, detail: explainRevert(s(data.reason)), tone: data.status === "filled" ? "ok" : data.status === "refused" ? "danger" : undefined, links: tx("hsk", data.tx, "trade") };
    case "revealed":
      return { title: `${who(data.seller)} revealed #${s(ref)} on chain: ${dirWord(n(data.direction) as 1 | -1)}`, links: tx("hsk", data.tx, "reveal") };
    case "anchored":
      return { title: `Start price of #${s(ref)} anchored`, detail: `TWAP tick ${s(data.startTick)}`, links: tx("hsk", data.tx, "anchor") };
    case "resolved": {
      const o = s(data.outcome);
      return {
        title: `#${s(ref)} judged ${o.toUpperCase()}`,
        detail: `tick ${s(data.startTick)} → ${s(data.endTick)} · move ${n(data.moveBps) > 0 ? "+" : ""}${s(data.moveBps)} bps${data.by && data.by !== "keeper" ? ` · by ${s(data.by)}` : ""}`,
        tone: o === "right" ? "ok" : o === "wrong" ? "danger" : undefined,
        links: tx("hsk", data.tx, "verdict"),
      };
    }
    case "refund-requested":
      return { title: `Trader opened an HSP refund order for #${s(ref)}`, detail: `asked ${who(data.seller)}`, links: [] };
    case "refunded":
      return { title: `${who(data.seller)} refunded $${n(data.amount).toFixed(2)} through HSP`, tone: "ok", links: tx("hsp", data.hspTx, "refund") };
    case "attested-refund":
      return { title: `Attestor signed the refund receipt for #${s(ref)}`, links: tx("hsp", data.hspTx, "refund") };
    case "refund-recorded":
      return { title: `Refund for #${s(ref)} recorded on chain, bond unlocked`, tone: "ok", links: tx("hsk", data.tx, "record") };
    case "refund-refused":
      return { title: `${who(data.seller)} refused to refund #${s(ref)}`, detail: `“${s(data.reason)}”`, tone: "danger", links: [] };
    case "refund-failed":
      return { title: `Refund for #${s(ref)} failed`, detail: explainRevert(s(data.reason)), tone: "danger", links: [] };
    case "slashed":
      return { title: `Bond slashed for sale ${s(data.saleIndex)} of #${s(ref)}`, detail: data.by ? `by ${s(data.by)}; the buyer is paid from the bond` : undefined, tone: "danger", links: tx("hsk", data.tx, "slash") };
    case "seller-idle":
      return { title: `${who(ref)} is idle`, detail: s(data.reason), links: [] };
    case "risk-set":
      return { title: "Vault risk limits changed on chain", detail: `by ${s(data.by)}`, tone: "accent", links: tx("hsk", data.tx, "setRisk") };
    case "pause":
      return { title: "Vault paused (kill switch)", tone: "danger", links: tx("hsk", data.tx, "pause") };
    case "resume":
      return { title: "Vault resumed", tone: "ok", links: tx("hsk", data.tx, "unpause") };
    case "keeper-error":
      return { title: `Keeper: ${s(ref)}`, detail: explainRevert(s(data.error)), tone: "warn", links: [] };
    default:
      return { title: kind, detail: JSON.stringify(data).slice(0, 160), links: [] };
  }
}
