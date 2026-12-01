import { readFileSync } from "node:fs";
import { BaseError, ContractFunctionRevertedError, decodeEventLog, parseAbi, type Abi, type Address, type Hex, type PrivateKeyAccount } from "viem";
import type { SaleReceipt, RefundReceipt } from "@jinjja/sdk";
import type { Ctx } from "../context.ts";

export const bookAbi = parseAbi([
  "struct Stats { uint32 calls; uint32 sold; uint32 right; uint32 wrong; uint32 voided; uint32 refunded; uint32 refundedOnTime; uint32 slashed; }",
  "struct Seller { address operator; address payout; uint128 bond; uint128 locked; Stats stats; string agentURI; }",
  "struct Signal { uint64 sellerId; uint40 committedAt; uint40 saleEnd; uint40 resolveAt; uint8 marketId; uint8 outcome; int8 direction; uint16 thresholdBps; uint16 maxSales; uint16 sales; uint96 price; uint40 refundDeadline; uint16 settled; int24 startTick; int24 endTick; bool anchored; bytes32 commitHash; }",
  "struct Sale { address buyer; uint88 amount; uint8 state; }",
  "function registerSeller(address payout, string agentURI) returns (uint256)",
  "function setAgentURI(string agentURI)",
  "function depositBond(uint256 amount)",
  "function withdrawBond(uint256 amount)",
  "function commit(uint8 marketId, uint32 saleWindow, uint32 horizon, uint16 thresholdBps, uint96 price, uint16 maxSales, bytes32 commitHash) returns (uint256)",
  "function recordSale(uint256 signalId, address buyer, bytes32 paymentRef, bytes32 hspTxHash, uint64 paymentChainId, uint256 amount, uint64 paidAt, bytes signature) returns (uint256)",
  "function reveal(uint256 signalId, int8 direction, bytes32 salt)",
  "function anchorStart(uint256 signalId)",
  "function resolve(uint256 signalId)",
  "function recordRefund(uint256 signalId, uint256 saleIndex, bytes32 refundRef, bytes32 hspTxHash, uint256 amount, bytes signature)",
  "function slash(uint256 signalId, uint256 saleIndex)",
  "function hashCall(address operator, uint8 marketId, int8 direction, bytes32 salt) view returns (bytes32)",
  "function sellerIdOf(address operator) view returns (uint256)",
  "function sellerCount() view returns (uint256)",
  "function signalCount() view returns (uint256)",
  "function getSeller(uint256 sellerId) view returns (Seller)",
  "function getSignal(uint256 signalId) view returns (Signal)",
  "function getSale(uint256 signalId, uint256 saleIndex) view returns (Sale)",
  "function freeBond(uint256 sellerId) view returns (uint256)",
  "function isOpen(uint256 signalId) view returns (bool)",
  "function openSignal(uint256 sellerId, uint8 marketId) view returns (uint256)",
  "function attestor() view returns (address)",
  "function bondToken() view returns (address)",
  "event Committed(uint256 indexed signalId, uint256 indexed sellerId, uint8 indexed marketId, bytes32 commitHash, uint64 saleEnd, uint64 resolveAt, uint16 thresholdBps, uint96 price, uint16 maxSales)",
  "event SaleRecorded(uint256 indexed signalId, uint256 indexed sellerId, address indexed buyer, uint256 saleIndex, bytes32 paymentRef, bytes32 hspTxHash, uint64 paymentChainId, uint256 amount, uint64 paidAt)",
  "event Resolved(uint256 indexed signalId, uint256 indexed sellerId, uint8 outcome, int24 startTick, int24 endTick, uint64 refundDeadline)",
  "event Slashed(uint256 indexed signalId, uint256 indexed sellerId, address indexed buyer, uint256 saleIndex, uint256 amount)",
]);

/** Custom errors from the compiled ABIs, so reverts come back by name (e.g. `TooEarly()`). */
function errorsOf(name: string): Abi {
  try {
    const abi = JSON.parse(readFileSync(new URL(`../../../../contracts/abi/${name}.json`, import.meta.url), "utf8")) as Abi;
    return abi.filter((x) => x.type === "error");
  } catch {
    return [];
  }
}
export const bookErrors = errorsOf("JinjjaBook");
export const vaultErrors = errorsOf("JinjjaVault");

/** One readable line for a failed contract call: the custom error name when there is one. */
export function revertReason(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (r?.data?.errorName) return `${r.data.errorName}(${(r.data.args ?? []).map(String).join(", ")})`;
    return e.shortMessage;
  }
  return (e as Error).message;
}

export const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

export interface SignalView {
  sellerId: bigint;
  committedAt: number;
  saleEnd: number;
  resolveAt: number;
  marketId: number;
  outcome: number;
  direction: number;
  thresholdBps: number;
  maxSales: number;
  sales: number;
  price: bigint;
  refundDeadline: number;
  startTick: number;
  endTick: number;
  anchored: boolean;
  commitHash: Hex;
}

/** Serialises writes per signer so nonces never collide inside one process. */
const queues = new Map<string, Promise<unknown>>();
function serial<T>(who: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(who) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  queues.set(who, next);
  return next;
}

export class BookClient {
  constructor(private ctx: Ctx) {}

  get address(): Address {
    return this.ctx.cfg.deployment.book;
  }

  /** Simulate first (a revert never costs gas or reaches the chain), then send and wait. */
  async write(account: PrivateKeyAccount, functionName: string, args: readonly unknown[]) {
    return serial(account.address, async () => {
      let request: unknown;
      try {
        ({ request } = await this.ctx.pub.simulateContract({ account, address: this.address, abi: [...bookAbi, ...bookErrors] as Abi, functionName: functionName as never, args: args as never }));
      } catch (e) {
        throw new Error(`${functionName}: ${revertReason(e)}`);
      }
      const hash = await this.ctx.wallet(account).writeContract(request as never);
      const receipt = await this.ctx.pub.waitForTransactionReceipt({ hash, timeout: 90_000 });
      if (receipt.status !== "success") throw new Error(`${functionName} reverted (${hash})`);
      return receipt;
    });
  }

  private events(receipt: { logs: { address: string; data: Hex; topics: Hex[] }[] }) {
    const out: { eventName: string; args: Record<string, unknown> }[] = [];
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== this.address.toLowerCase()) continue;
      try {
        out.push(decodeEventLog({ abi: bookAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] }) as never);
      } catch {
        /* other event */
      }
    }
    return out;
  }

  async commit(account: PrivateKeyAccount, a: { marketId: number; saleWindow: number; horizon: number; thresholdBps: number; price: bigint; maxSales: number; commitHash: Hex }) {
    const r = await this.write(account, "commit", [a.marketId, a.saleWindow, a.horizon, a.thresholdBps, a.price, a.maxSales, a.commitHash]);
    const ev = this.events(r).find((e) => e.eventName === "Committed");
    if (!ev) throw new Error("no Committed event");
    const signalId = Number(ev.args.signalId as bigint);
    const saleEnd = Number(ev.args.saleEnd as bigint);
    return { signalId, tx: r.transactionHash, committedAt: saleEnd - a.saleWindow };
  }

  async reveal(account: PrivateKeyAccount, signalId: number, direction: 1 | -1, salt: Hex) {
    return (await this.write(account, "reveal", [BigInt(signalId), direction, salt])).transactionHash;
  }

  async anchorStart(account: PrivateKeyAccount, signalId: number) {
    return (await this.write(account, "anchorStart", [BigInt(signalId)])).transactionHash;
  }

  async recordSale(account: PrivateKeyAccount, r: SaleReceipt, sig: Hex) {
    const rc = await this.write(account, "recordSale", [r.signalId, r.buyer, r.paymentRef, r.hspTxHash, r.paymentChainId, r.amount, r.paidAt, sig]);
    const ev = this.events(rc).find((e) => e.eventName === "SaleRecorded");
    return { saleIndex: Number((ev?.args.saleIndex as bigint) ?? 0n), tx: rc.transactionHash };
  }

  async resolve(account: PrivateKeyAccount, signalId: number) {
    const rc = await this.write(account, "resolve", [BigInt(signalId)]);
    const ev = this.events(rc).find((e) => e.eventName === "Resolved");
    return {
      tx: rc.transactionHash,
      outcome: Number(ev?.args.outcome ?? 0),
      startTick: Number(ev?.args.startTick ?? 0),
      endTick: Number(ev?.args.endTick ?? 0),
      refundDeadline: Number((ev?.args.refundDeadline as bigint) ?? 0n),
    };
  }

  async recordRefund(account: PrivateKeyAccount, r: RefundReceipt, sig: Hex) {
    return (await this.write(account, "recordRefund", [r.signalId, r.saleIndex, r.refundRef, r.hspTxHash, r.amount, sig])).transactionHash;
  }

  async slash(account: PrivateKeyAccount, signalId: number, saleIndex: number) {
    return (await this.write(account, "slash", [BigInt(signalId), BigInt(saleIndex)])).transactionHash;
  }

  async sellerId(operator: Address): Promise<bigint> {
    return this.ctx.pub.readContract({ address: this.address, abi: bookAbi, functionName: "sellerIdOf", args: [operator] });
  }

  async seller(operator: Address) {
    const id = await this.sellerId(operator);
    if (id === 0n) return undefined;
    const s = await this.ctx.pub.readContract({ address: this.address, abi: bookAbi, functionName: "getSeller", args: [id] });
    return { id, ...s };
  }

  async sellerStats(operator: Address) {
    const s = await this.seller(operator);
    const st = s?.stats;
    return {
      calls: Number(st?.calls ?? 0),
      right: Number(st?.right ?? 0),
      wrong: Number(st?.wrong ?? 0),
      slashed: Number(st?.slashed ?? 0),
      refunded: Number(st?.refunded ?? 0),
    };
  }

  async payoutOf(operator: Address): Promise<Address> {
    const s = await this.seller(operator);
    if (!s) throw new Error(`${operator} is not a registered seller`);
    return s.payout;
  }

  async freeBond(operator: Address): Promise<bigint> {
    const id = await this.sellerId(operator);
    if (id === 0n) return 0n;
    return this.ctx.pub.readContract({ address: this.address, abi: bookAbi, functionName: "freeBond", args: [id] });
  }

  /** True when the book itself holds no open call for this seller on this market. */
  async slotFree(operator: Address, marketId: number): Promise<boolean> {
    const id = await this.sellerId(operator);
    if (id === 0n) return false;
    const open = await this.ctx.pub.readContract({ address: this.address, abi: bookAbi, functionName: "openSignal", args: [id, marketId] });
    if (open === 0n) return true;
    return !(await this.ctx.pub.readContract({ address: this.address, abi: bookAbi, functionName: "isOpen", args: [open] }));
  }

  async signal(signalId: number): Promise<SignalView> {
    const s = await this.ctx.pub.readContract({ address: this.address, abi: bookAbi, functionName: "getSignal", args: [BigInt(signalId)] });
    return {
      sellerId: s.sellerId,
      committedAt: Number(s.committedAt),
      saleEnd: Number(s.saleEnd),
      resolveAt: Number(s.resolveAt),
      marketId: Number(s.marketId),
      outcome: Number(s.outcome),
      direction: Number(s.direction),
      thresholdBps: Number(s.thresholdBps),
      maxSales: Number(s.maxSales),
      sales: Number(s.sales),
      price: s.price,
      refundDeadline: Number(s.refundDeadline),
      startTick: Number(s.startTick),
      endTick: Number(s.endTick),
      anchored: s.anchored,
      commitHash: s.commitHash,
    };
  }

  /** One-time seller setup: register, approve and post the bond. */
  async ensureSeller(account: PrivateKeyAccount, agentURI: string, bondUsd6: bigint) {
    if ((await this.sellerId(account.address)) === 0n) await this.write(account, "registerSeller", [account.address, agentURI]);
    const s = await this.seller(account.address);
    if (s && s.bond < bondUsd6) {
      const token = (await this.ctx.pub.readContract({ address: this.address, abi: bookAbi, functionName: "bondToken" })) as Address;
      const need = bondUsd6 - s.bond;
      await serial(account.address, async () => {
        const h = await this.ctx.wallet(account).writeContract({ address: token, abi: erc20Abi, functionName: "approve", args: [this.address, need], account, chain: undefined } as never);
        await this.ctx.pub.waitForTransactionReceipt({ hash: h });
      });
      await this.write(account, "depositBond", [need]);
    }
  }
}
