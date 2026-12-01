import {
  encodeAbiParameters,
  keccak256,
  stringToHex,
  type Address,
  type Hex,
  type LocalAccount,
  type TypedDataDomain,
} from "viem";

export type Direction = 1 | -1;

/**
 * The sealed call: keccak256(abi.encode(chainId, book, operator, marketId, direction, salt)).
 * Binding chain + book + seller means a seal can't be replayed anywhere else; the random salt means
 * the two possible directions can't be brute-forced from the hash.
 */
export function hashCall(p: { chainId: number; book: Address; operator: Address; marketId: number; direction: Direction; salt: Hex }): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "address" }, { type: "uint8" }, { type: "int8" }, { type: "bytes32" }],
      [BigInt(p.chainId), p.book, p.operator, p.marketId, p.direction, p.salt],
    ),
  );
}

/** Reference for an HSP payment, unique per payment request. */
export const paymentRef = (paymentRequestId: string): Hex => keccak256(stringToHex(`hsp:${paymentRequestId}`));

export function bookDomain(chainId: number, book: Address): TypedDataDomain {
  return { name: "Jinjja", version: "1", chainId, verifyingContract: book };
}

export const SALE_TYPES = {
  Sale: [
    { name: "signalId", type: "uint256" },
    { name: "buyer", type: "address" },
    { name: "paymentRef", type: "bytes32" },
    { name: "hspTxHash", type: "bytes32" },
    { name: "paymentChainId", type: "uint64" },
    { name: "amount", type: "uint256" },
    { name: "paidAt", type: "uint64" },
  ],
} as const;

export const REFUND_TYPES = {
  Refund: [
    { name: "signalId", type: "uint256" },
    { name: "saleIndex", type: "uint256" },
    { name: "refundRef", type: "bytes32" },
    { name: "hspTxHash", type: "bytes32" },
    { name: "amount", type: "uint256" },
  ],
} as const;

export interface SaleReceipt {
  signalId: bigint;
  buyer: Address;
  paymentRef: Hex;
  hspTxHash: Hex;
  paymentChainId: bigint;
  amount: bigint;
  paidAt: bigint;
}

export interface RefundReceipt {
  signalId: bigint;
  saleIndex: bigint;
  refundRef: Hex;
  hspTxHash: Hex;
  amount: bigint;
}

/** Attestor signature over a settled HSP sale (only ever issued from a payment-safe gateway status). */
export function signSale(attestor: LocalAccount, domain: TypedDataDomain, r: SaleReceipt): Promise<Hex> {
  return attestor.signTypedData({ domain, types: SALE_TYPES, primaryType: "Sale", message: r });
}

export function signRefund(attestor: LocalAccount, domain: TypedDataDomain, r: RefundReceipt): Promise<Hex> {
  return attestor.signTypedData({ domain, types: REFUND_TYPES, primaryType: "Refund", message: r });
}

/** USD (6 decimals) helpers: the book prices calls in 6-decimal USD, like USDT/USDC. */
export const toUsd6 = (usd: number | string) => BigInt(Math.round(Number(usd) * 1_000_000));
export const fromUsd6 = (v: bigint) => Number(v) / 1_000_000;

export enum Outcome {
  Open = 0,
  Right = 1,
  Wrong = 2,
  Void = 3,
}
