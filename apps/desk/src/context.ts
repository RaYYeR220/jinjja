import { createPublicClient, createWalletClient, defineChain, http, type Address, type PrivateKeyAccount, type PublicClient } from "viem";
import { HspClient, selectToken, type HspToken } from "@jinjja/hsp";
import { bookDomain } from "@jinjja/sdk";
import type { Config } from "./config.ts";
import { logEvent, openDb, type Db } from "./lib/db.ts";
import { BookClient } from "./lib/book.ts";
import { VaultClient } from "./lib/vault.ts";

export const hsk = (cfg: Config) =>
  defineChain({
    id: cfg.deployment.chainId,
    name: cfg.deployment.chainId === 177 ? "HashKey Chain" : `chain ${cfg.deployment.chainId}`,
    nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
    blockExplorers: { default: { name: "Blockscout", url: cfg.explorer } },
  });

export interface Ctx {
  cfg: Config;
  db: Db;
  pub: PublicClient;
  wallet: (a: PrivateKeyAccount) => ReturnType<typeof createWalletClient>;
  book: BookClient;
  vault?: VaultClient;
  /** HSP client per agent so every gateway call in the trace says who made it. */
  hsp: (agent: string) => HspClient;
  token: () => Promise<HspToken>;
  domain: ReturnType<typeof bookDomain>;
}

export function makeCtx(cfg: Config, db?: Db): Ctx {
  const chain = hsk(cfg);
  const pub = createPublicClient({ chain, transport: http(cfg.rpcUrl, { retryCount: 3, timeout: 20_000 }) }) as PublicClient;
  const wallets = new Map<string, ReturnType<typeof createWalletClient>>();
  const wallet = (a: PrivateKeyAccount) => {
    let w = wallets.get(a.address);
    if (!w) {
      w = createWalletClient({ account: a, chain, transport: http(cfg.rpcUrl, { retryCount: 2, timeout: 30_000 }) });
      wallets.set(a.address, w);
    }
    return w;
  };
  const theDb = db ?? openDb(cfg.dataDir);
  const clients = new Map<string, HspClient>();
  const hsp = (agent: string) => {
    let c = clients.get(agent);
    if (!c) {
      c = new HspClient({
        url: cfg.hsp.url,
        merchantName: cfg.hsp.merchantName,
        clientName: `jinjja-${agent}`,
        onEvent: (e) => logEvent(theDb, "hsp", agent, { tool: e.tool, ok: e.ok, ms: e.ms, args: redact(e.args), result: e.result, error: e.error }),
      });
      clients.set(agent, c);
    }
    return c;
  };
  let tokenCache: HspToken | undefined;
  const token = async () => {
    if (tokenCache) return tokenCache;
    const { tokens } = await hsp("desk").chainConfig();
    tokenCache = selectToken(tokens, { network: cfg.hsp.network, symbol: cfg.hsp.symbol });
    return tokenCache;
  };
  const ctx: Ctx = {
    cfg,
    db: theDb,
    pub,
    wallet,
    book: undefined as unknown as BookClient,
    hsp,
    token,
    domain: bookDomain(cfg.deployment.chainId, cfg.deployment.book),
  };
  ctx.book = new BookClient(ctx);
  if (cfg.deployment.vault) ctx.vault = new VaultClient(ctx, cfg.deployment.vault as Address);
  return ctx;
}

/** Signatures and mandates are not secrets, but they are noise in a public trace. */
function redact(args: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === "signature" && typeof v === "string") out[k] = `${v.slice(0, 10)}…${v.slice(-6)}`;
    else if (k === "payment_mandate_json" || k === "payment_payload" || k === "payment_mandate_contents") out[k] = "(object)";
    else out[k] = v;
  }
  return out;
}
