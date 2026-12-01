export const usd = (n: number | null | undefined, digits = 2) => (n === null || n === undefined || !Number.isFinite(n) ? "—" : `$${n.toFixed(digits)}`);

export const signedUsd = (n: number, digits = 3) => `${n >= 0 ? "+" : "−"}$${Math.abs(n).toFixed(digits)}`;

export const pct = (x: number, digits = 0) => `${(x * 100).toFixed(digits)}%`;

export const bpsPct = (bps: number, digits = 1) => `${(bps / 100).toFixed(digits)}%`;

export const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0");

export const short = (h: string | null | undefined, head = 6, tail = 4) => (!h ? "—" : h.length <= head + tail + 1 ? h : `${h.slice(0, head)}…${h.slice(-tail)}`);

export const dirWord = (d: 1 | -1 | null | undefined) => (d === 1 ? "up" : d === -1 ? "down" : "sealed");

/** mm:ss or h:mm:ss for a non-negative number of seconds. */
export function clockDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(h ? 2 : 1, "0");
  return h ? `${h}:${mm}:${String(r).padStart(2, "0")}` : `${mm}:${String(r).padStart(2, "0")}`;
}

/** "12 min", "1 h 5 min", "40 s" */
export function humanDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h} h ${rm} min` : `${h} h`;
}

export const timeOf = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

export const dateTimeOf = (ms: number) =>
  new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function ago(ms: number, nowMs = Date.now()): string {
  const d = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (d < 60) return `${d}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}

export const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
