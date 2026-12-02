import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

export interface SignalRow {
  id: number;
  seller: string;
  market_id: number;
  direction: number;
  salt: string;
  commit_hash: string;
  threshold_bps: number;
  price_usd6: number;
  max_sales: number;
  confidence: number;
  basis: string;
  teaser: string;
  committed_at: number;
  sale_end: number;
  resolve_at: number;
  commit_tx: string;
  reveal_tx: string | null;
  resolve_tx: string | null;
  outcome: number;
  start_tick: number | null;
  end_tick: number | null;
  refund_deadline: number | null;
  reserved_until: number | null;
  reserved_by: string | null;
}

export interface SaleRow {
  id: number;
  signal_id: number;
  sale_index: number | null;
  buyer: string;
  payer: string;
  flow_id: string;
  payment_request_id: string;
  amount_usd6: number;
  status: string;
  hsp_tx: string | null;
  hsp_network: string | null;
  paid_at: number | null;
  receipt_sig: string | null;
  record_tx: string | null;
  refund_flow_id: string | null;
  refund_request_id: string | null;
  refund_status: string | null;
  refund_hsp_tx: string | null;
  refund_sig: string | null;
  refund_record_tx: string | null;
  refund_refused: number;
  slash_tx: string | null;
  created_at: number;
}

export function openDb(dataDir: string, file = "desk.sqlite"): Db {
  if (file !== ":memory:") mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(file === ":memory:" ? ":memory:" : join(dataDir, file));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS signals (
      id INTEGER PRIMARY KEY, seller TEXT NOT NULL, market_id INTEGER NOT NULL, direction INTEGER NOT NULL, salt TEXT NOT NULL,
      commit_hash TEXT NOT NULL, threshold_bps INTEGER NOT NULL, price_usd6 INTEGER NOT NULL, max_sales INTEGER NOT NULL,
      confidence REAL NOT NULL, basis TEXT NOT NULL, teaser TEXT NOT NULL, committed_at INTEGER NOT NULL, sale_end INTEGER NOT NULL,
      resolve_at INTEGER NOT NULL, commit_tx TEXT NOT NULL, reveal_tx TEXT, resolve_tx TEXT, outcome INTEGER NOT NULL DEFAULT 0,
      start_tick INTEGER, end_tick INTEGER, refund_deadline INTEGER, reserved_until INTEGER, reserved_by TEXT
    );
    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT, signal_id INTEGER NOT NULL, sale_index INTEGER, buyer TEXT NOT NULL, payer TEXT NOT NULL,
      flow_id TEXT NOT NULL UNIQUE, payment_request_id TEXT NOT NULL, amount_usd6 INTEGER NOT NULL, status TEXT NOT NULL,
      hsp_tx TEXT, hsp_network TEXT, paid_at INTEGER, receipt_sig TEXT, record_tx TEXT,
      refund_flow_id TEXT, refund_request_id TEXT, refund_status TEXT, refund_hsp_tx TEXT, refund_sig TEXT, refund_record_tx TEXT,
      refund_refused INTEGER NOT NULL DEFAULT 0, slash_tx TEXT, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS trades (
      id INTEGER PRIMARY KEY AUTOINCREMENT, signal_id INTEGER, market_id INTEGER NOT NULL, side TEXT NOT NULL,
      amount_in TEXT NOT NULL, amount_out TEXT, tx TEXT, status TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, signal_id INTEGER NOT NULL, action TEXT NOT NULL, checks TEXT NOT NULL,
      note TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, ref TEXT, json TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `);
  for (const col of ["refund_deadline INTEGER", "reserved_until INTEGER", "reserved_by TEXT"]) {
    try {
      db.exec(`ALTER TABLE signals ADD COLUMN ${col}`);
    } catch {
      /* already there */
    }
  }
  return db;
}

type Listener = (e: { id: number; kind: string; ref: string | null; data: unknown; at: number }) => void;
const listeners = new Set<Listener>();
export const onEvent = (l: Listener) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Append to the public timeline (streamed to the web app over SSE). */
const scrub = (v: unknown): unknown => {
  if (typeof v === "string") {
    if (!/<(!doctype|html|head|body)\b/i.test(v)) return v;
    return /attention required|you have been blocked|cloudflare/i.test(v) ? "the gateway's firewall blocked the request" : "the gateway answered with an HTML page";
  }
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)]));
  return v;
};

/** Scrub a stored event's JSON text (rows written before scrubbing existed). */
export const scrubJson = (json: string) => JSON.stringify(scrub(JSON.parse(json)));

export function logEvent(db: Db, kind: string, ref: string | number | null, raw: unknown) {
  const at = Date.now();
  const data = scrub(raw);
  const r = db.prepare("INSERT INTO events (kind, ref, json, at) VALUES (?, ?, ?, ?)").run(kind, ref === null ? null : String(ref), JSON.stringify(data), at);
  const e = { id: Number(r.lastInsertRowid), kind, ref: ref === null ? null : String(ref), data, at };
  if (process.env.JINJJA_LOG) console.log(`[${new Date(at).toISOString().slice(11, 19)}] ${kind} ${e.ref ?? ""} ${JSON.stringify(data).slice(0, 220)}`);
  for (const l of listeners) l(e);
  return e;
}

export const kvGet = (db: Db, k: string) => (db.prepare("SELECT v FROM kv WHERE k = ?").get(k) as { v: string } | undefined)?.v;
export const kvSet = (db: Db, k: string, v: string) => db.prepare("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, v);
