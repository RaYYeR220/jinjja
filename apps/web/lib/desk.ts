/** Where the desk lives and how to talk to it. Every call is client-side; the desk sends CORS `*`. */

export const DESK_URL = (process.env.NEXT_PUBLIC_DESK_URL ?? "http://localhost:8787").replace(/\/+$/, "");

export const EXTENSION_URI = "https://github.com/RaYYeR220/jinjja/blob/main/docs/a2a-sealed-calls.md";
export const REPO_URL = process.env.NEXT_PUBLIC_REPO_URL ?? "https://github.com/RaYYeR220/jinjja";

export const MCP_URL = `${DESK_URL}/mcp`;
export const cardUrl = (seller: string) => `${DESK_URL}/a2a/${seller}/.well-known/agent-card.json`;

export class DeskError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown,
  ) {
    super(message);
  }
}

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: unknown = undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const msg = body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : `${res.status} ${res.statusText}`;
    throw new DeskError(msg, res.status, body);
  }
  return body as T;
}

export async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${DESK_URL}${path}`, { cache: "no-store", ...init });
  return parse<T>(res);
}

export async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${DESK_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return parse<T>(res);
}

const trimSlash = (s: string) => s.replace(/\/+$/, "");
export const hskTxUrl = (explorer: string | undefined, tx: string) => (explorer ? `${trimSlash(explorer)}/tx/${tx}` : undefined);
export const hskAddressUrl = (explorer: string | undefined, a: string) => (explorer ? `${trimSlash(explorer)}/address/${a}` : undefined);
export const hspTxUrl = (explorer: string | undefined, tx: string) => (explorer ? `${trimSlash(explorer)}/tx/${tx}` : undefined);
