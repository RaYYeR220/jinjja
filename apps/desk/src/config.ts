import { readFileSync, existsSync } from "node:fs";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { Address, Hex } from "viem";

const env = (k: string, d?: string) => {
  const v = process.env[k];
  if (v === undefined || v === "") {
    if (d === undefined) throw new Error(`missing env ${k}`);
    return d;
  }
  return v;
};
const key = (k: string) => privateKeyToAccount(env(k) as Hex);

export interface Deployment {
  chainId: number;
  book: Address;
  vaultFactory?: Address;
  vault?: Address;
  identityRegistry?: Address;
  reputationRegistry?: Address;
  deployedAtBlock?: number;
}

export interface SellerKeys {
  gap: PrivateKeyAccount;
  drift: PrivateKeyAccount;
  fade: PrivateKeyAccount;
  loud: PrivateKeyAccount;
}

export interface Config {
  port: number;
  publicUrl: string;
  dataDir: string;
  rpcUrl: string;
  explorer: string;
  deployment: Deployment;
  attestor: PrivateKeyAccount;
  keeper: PrivateKeyAccount;
  trader: PrivateKeyAccount;
  /** Owner of the demo vault (risk settings change through the chat). */
  vaultOwner: PrivateKeyAccount;
  sellers: SellerKeys;
  hsp: {
    url: string;
    merchantName: string;
    network: string;
    symbol: string;
    explorer: string;
  };
  /** Sellers that refuse to refund (the tip-room archetype). */
  refusers: string[];
  /** Agent loop switches (off in tests). */
  loops: { sellers: boolean; trader: boolean; keeper: boolean };
  /** Per-visitor caps for the public demo endpoints. */
  demo: { buysPerIpPerHour: number; tradesPerIpPerHour: number; maxTradeUsd: number };
  trader_policy: {
    dailyBudgetUsd: number;
    maxPriceUsd: number;
    minRecordCalls: number;
    minHitRate: number;
    /** Required hit-rate edge over a coin flip on the same windows (0.03 = 3 points). */
    minEdge: number;
    tradeUsd: number;
  };
}

export function loadDeployment(chainId: number, file?: string): Deployment {
  const path = file ?? new URL(`../../../contracts/deployments/${chainId}.json`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  if (!existsSync(path)) throw new Error(`deployment file not found: ${path}`);
  const d = JSON.parse(readFileSync(path, "utf8"));
  return { chainId, ...d };
}

export function loadConfig(): Config {
  const chainId = Number(env("CHAIN_ID", "177"));
  return {
    port: Number(env("PORT", "8787")),
    publicUrl: env("PUBLIC_URL", "http://localhost:8787"),
    dataDir: env("DATA_DIR", "./data"),
    rpcUrl: env("RPC_URL", chainId === 177 ? "https://mainnet.hsk.xyz" : "http://127.0.0.1:8646"),
    explorer: env("EXPLORER", "https://hsk.blockscout.com"),
    deployment: process.env.DEPLOYMENT_JSON ? JSON.parse(process.env.DEPLOYMENT_JSON) : loadDeployment(chainId, process.env.DEPLOYMENT_FILE),
    attestor: key("ATTESTOR_KEY"),
    keeper: key("KEEPER_KEY"),
    trader: key("TRADER_KEY"),
    vaultOwner: key(process.env.VAULT_OWNER_KEY ? "VAULT_OWNER_KEY" : "KEEPER_KEY"),
    sellers: { gap: key("SELLER_GAP_KEY"), drift: key("SELLER_DRIFT_KEY"), fade: key("SELLER_FADE_KEY"), loud: key("SELLER_LOUD_KEY") },
    hsp: {
      url: env("HSP_MCP_URL", "https://mcp-qa.hashkeymerchant.com/"),
      merchantName: env("HSP_MERCHANT_NAME", "Jinjja"),
      network: env("HSP_NETWORK", "sepolia"),
      symbol: env("HSP_COIN", "USDC"),
      explorer: env("HSP_EXPLORER", "https://sepolia.etherscan.io"),
    },
    refusers: env("REFUSERS", "loud").split(",").map((s) => s.trim()).filter(Boolean),
    loops: {
      sellers: env("LOOP_SELLERS", "1") === "1",
      trader: env("LOOP_TRADER", "1") === "1",
      keeper: env("LOOP_KEEPER", "1") === "1",
    },
    demo: {
      buysPerIpPerHour: Number(env("DEMO_BUYS_PER_IP_PER_HOUR", "3")),
      tradesPerIpPerHour: Number(env("DEMO_TRADES_PER_IP_PER_HOUR", "2")),
      maxTradeUsd: Number(env("DEMO_MAX_TRADE_USD", "0.5")),
    },
    trader_policy: {
      dailyBudgetUsd: Number(env("TRADER_DAILY_BUDGET_USD", "3")),
      maxPriceUsd: Number(env("TRADER_MAX_PRICE_USD", "0.4")),
      minRecordCalls: Number(env("TRADER_MIN_RECORD_CALLS", "3")),
      minHitRate: Number(env("TRADER_MIN_HIT_RATE", "0.45")),
      minEdge: Number(env("TRADER_MIN_EDGE", "0.03")),
      tradeUsd: Number(env("TRADER_TRADE_USD", "0.4")),
    },
  };
}
