import { parseAbi, type Abi, type Address, type Hex, type PrivateKeyAccount } from "viem";
import { revertReason, vaultErrors } from "./book.ts";
import type { Ctx } from "../context.ts";
import { MARKETS, tickToPrice, twapTick, type Market } from "./markets.ts";

export const vaultAbi = parseAbi([
  "struct Risk { uint96 maxTradeUsd; uint16 maxExposureBps; uint16 maxDailyLossBps; uint32 minSecondsBetweenTrades; uint16 maxSlippageBps; uint16 stopLossBps; uint8 allowedAssets; }",
  "struct HardCaps { uint96 maxTradeUsd; uint16 maxExposureBps; uint16 maxDailyLossBps; uint32 minSecondsBetweenTrades; uint16 maxSlippageBps; uint16 stopLossBps; }",
  "struct Position { uint128 amount; uint96 costUsd; int24 entryTick; }",
  "function buy(uint8 assetId, uint256 usdtIn, uint256 minOut, uint256 signalId) returns (uint256)",
  "function sell(uint8 assetId, uint256 amountIn, uint256 minOut, uint256 signalId) returns (uint256)",
  "function stopOut(uint8 assetId) returns (uint256)",
  "function setRisk(Risk risk)",
  "function pause()",
  "function unpause()",
  "function paused() view returns (bool)",
  "function getRisk() view returns (Risk)",
  "function hardCaps() view returns (HardCaps)",
  "function nav() view returns (uint256)",
  "function exposure() view returns (uint256)",
  "function breakerTripped() view returns (bool)",
  "function getPosition(uint8 assetId) view returns (Position)",
  "function twapTick(uint8 assetId) view returns (int24)",
  "function assetCount() view returns (uint256)",
]);

export interface RiskPatch {
  maxTradeUsd?: number;
  maxExposureBps?: number;
  maxDailyLossBps?: number;
  minSecondsBetweenTrades?: number;
  maxSlippageBps?: number;
  stopLossBps?: number;
  assets?: string[];
}

/** Vault asset ids follow the market ids (HSK=0, ETH=1, BTC=2). */
const assetId = (m: Market) => m.id;

export class VaultClient {
  constructor(
    private ctx: Ctx,
    readonly address: Address,
  ) {}

  private async send(account: PrivateKeyAccount, functionName: string, args: readonly unknown[]): Promise<Hex> {
    let request: unknown;
    try {
      ({ request } = await this.ctx.pub.simulateContract({ account, address: this.address, abi: [...vaultAbi, ...vaultErrors] as Abi, functionName: functionName as never, args: args as never }));
    } catch (e) {
      throw new Error(`${functionName}: ${revertReason(e)}`);
    }
    const hash = await this.ctx.wallet(account).writeContract(request as never);
    const r = await this.ctx.pub.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (r.status !== "success") throw new Error(`${functionName} reverted (${hash})`);
    return hash;
  }

  /** minOut is left at 0: the vault itself enforces the TWAP floor, which is the safety that matters. */
  buy(agent: PrivateKeyAccount, m: Market, usd: number, signalId: number) {
    return this.send(agent, "buy", [assetId(m), BigInt(Math.round(usd * 1e6)), 0n, BigInt(signalId)]);
  }

  sell(agent: PrivateKeyAccount, m: Market, amount: bigint, signalId: number) {
    return this.send(agent, "sell", [assetId(m), amount, 0n, BigInt(signalId)]);
  }

  stopOut(caller: PrivateKeyAccount, m: Market) {
    return this.send(caller, "stopOut", [assetId(m)]);
  }

  async positionOf(m: Market): Promise<bigint> {
    const p = await this.ctx.pub.readContract({ address: this.address, abi: vaultAbi, functionName: "getPosition", args: [assetId(m)] });
    return p.amount;
  }

  async setPaused(paused: boolean): Promise<Hex> {
    return this.send(this.ctx.cfg.vaultOwner, paused ? "pause" : "unpause", []);
  }

  async setRisk(p: RiskPatch): Promise<{ tx: Hex; clamped: string[] }> {
    const [cur, caps] = await Promise.all([
      this.ctx.pub.readContract({ address: this.address, abi: vaultAbi, functionName: "getRisk" }),
      this.ctx.pub.readContract({ address: this.address, abi: vaultAbi, functionName: "hardCaps" }),
    ]);
    const clamped: string[] = [];
    const clamp = <T extends number | bigint>(name: string, v: T, cap: T): T => {
      if (v > cap) {
        clamped.push(`${name}≤${String(cap)}`);
        return cap;
      }
      return v;
    };
    let mask = cur.allowedAssets;
    if (p.assets) {
      mask = 0;
      for (const sym of p.assets) {
        const m = MARKETS.find((x) => x.symbol === sym);
        if (m) mask |= 1 << m.id;
      }
    }
    const next = {
      maxTradeUsd: clamp("maxTradeUsd", p.maxTradeUsd !== undefined ? BigInt(Math.round(p.maxTradeUsd * 1e6)) : cur.maxTradeUsd, caps.maxTradeUsd),
      maxExposureBps: clamp("maxExposureBps", p.maxExposureBps ?? cur.maxExposureBps, caps.maxExposureBps),
      maxDailyLossBps: clamp("maxDailyLossBps", p.maxDailyLossBps ?? cur.maxDailyLossBps, caps.maxDailyLossBps),
      minSecondsBetweenTrades: Math.max(p.minSecondsBetweenTrades ?? cur.minSecondsBetweenTrades, caps.minSecondsBetweenTrades),
      maxSlippageBps: clamp("maxSlippageBps", p.maxSlippageBps ?? cur.maxSlippageBps, caps.maxSlippageBps),
      stopLossBps: clamp("stopLossBps", p.stopLossBps ?? cur.stopLossBps, caps.stopLossBps),
      allowedAssets: mask,
    };
    const tx = await this.send(this.ctx.cfg.vaultOwner, "setRisk", [next]);
    return { tx, clamped };
  }

  async state() {
    const [risk, paused, nav] = await Promise.all([
      this.ctx.pub.readContract({ address: this.address, abi: vaultAbi, functionName: "getRisk" }),
      this.ctx.pub.readContract({ address: this.address, abi: vaultAbi, functionName: "paused" }),
      this.ctx.pub.readContract({ address: this.address, abi: vaultAbi, functionName: "nav" }),
    ]);
    const positions = [];
    for (const m of MARKETS) {
      const pos = await this.ctx.pub.readContract({ address: this.address, abi: vaultAbi, functionName: "getPosition", args: [m.id] }).catch(() => undefined);
      if (!pos || pos.amount === 0n) continue;
      const amount = pos.amount;
      const cost = pos.costUsd;
      const price = tickToPrice(m, await twapTick(this.ctx.pub, m, 300));
      const qty = Number(amount) / 10 ** m.baseDecimals;
      positions.push({ symbol: m.symbol, qty, costUsd: Number(cost) / 1e6, valueUsd: qty * price, pnlUsd: qty * price - Number(cost) / 1e6 });
    }
    const navUsd = Number(nav) / 1e6;
    const valued = positions.reduce((s, p) => s + p.valueUsd, 0);
    return {
      address: this.address,
      paused,
      navUsd,
      usdtUsd: navUsd - valued,
      positions,
      pnlTodayUsd: positions.reduce((s, p) => s + p.pnlUsd, 0),
      risk: {
        maxTradeUsd: Number(risk.maxTradeUsd) / 1e6,
        maxExposureBps: risk.maxExposureBps,
        maxDailyLossBps: risk.maxDailyLossBps,
        minSecondsBetweenTrades: risk.minSecondsBetweenTrades,
        maxSlippageBps: risk.maxSlippageBps,
        stopLossBps: risk.stopLossBps,
        assets: MARKETS.filter((m) => (risk.allowedAssets >> m.id) & 1).map((m) => m.symbol),
      },
    };
  }
}
