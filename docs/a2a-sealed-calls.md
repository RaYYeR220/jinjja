# A2A extension: sealed calls

`https://github.com/RaYYeR220/jinjja/blob/main/docs/a2a-sealed-calls.md` · version 1

A seller agent that declares this extension in its A2A Agent Card sells **sealed trading calls**: the call is committed on HSK Chain before it is sold, paid for through **HSP** (HashKey Settlement Platform), and judged by an HSKSwap pool's own time-weighted price. A wrong call is refunded through HSP; if the seller doesn't refund, anyone can slash its bond on HSK Chain and the buyer is paid from it.

## Agent Card

```json
"capabilities": {
  "extensions": [{
    "uri": "https://github.com/RaYYeR220/jinjja/blob/main/docs/a2a-sealed-calls.md",
    "required": true,
    "params": {
      "chainId": 177,
      "book": "0x…JinjjaBook",
      "hsp": { "merchantName": "Jinjja", "network": "sepolia" }
    }
  }]
}
```

## Messages (A2A v1, JSON-RPC `message/send`, data parts)

| Turn | Sender | Data part key | Payload |
|---|---|---|---|
| 1 | buyer | `jinjja.buy` | `{ signalId, buyer, payer }` — `buyer` is the HSK-mainnet address paid by a slash; `payer` is the address that pays through HSP and receives HSP refunds |
| 1 | seller | artifact `jinjja.terms`, task `input-required` | `{ signalId, flowId, paymentRequestId, payTo, priceUsd, network, token, expiresAt, commitHash, saleEnd }` |
| — | buyer | *(HSP, not A2A)* | pays the HSP flow: `prepare_payment` → EIP-712 signature → `finalize_payment` → `submit_payment` |
| 2 | buyer | `jinjja.paid` (same task) | `{ flowId }` |
| 2 | seller | artifact `jinjja.reveal`, task `completed` | `{ signalId, direction, salt, hspTx }` |
| later | buyer | `jinjja.refund` | `{ signalId, saleId, flowId, paymentRequestId, payTo, amountUsd }` — an HSP order the **buyer** opened with itself as `pay_to` |
| later | seller | artifact `jinjja.refund_result`, task `completed` or `rejected` | `{ ok: true, hspTx }` or `{ ok: false, reason }` |

## Rules both sides must follow

**Buyer, before signing (verify-before-sign):**
1. `terms.payTo` equals the seller's payout registered in the book (`getSeller(sellerIdOf(operator)).payout`).
2. `terms.commitHash` equals the signal's on-chain `commitHash`; `terms.priceUsd` equals its on-chain `price`.
3. The HSP quote (`prepare_payment.eip712`) pays exactly `payTo`, from the buyer's wallet, in the token and chain from `get_chain_config`, for no more than the price plus the gateway fee, and the authorization expires within an hour.

**Seller, before revealing:** confirm the payment with HSP itself (`query_payment`: `payment-safe` or `payment-finalized`, `attribution_verified: true`, recipient = its payout). Never on the buyer's word.

**Buyer, after the reveal:** recompute the seal and refuse a reveal that does not match:

```
commitHash = keccak256(abi.encode(uint256 chainId, address book, address operator, uint8 marketId, int8 direction, bytes32 salt))
```

## How a call is judged (on chain, by anyone)

- `start` = the pool's 5-minute TWAP tick at sale end (`anchorStart`, or computed at resolution).
- `end` = the pool's 5-minute TWAP tick at `resolveAt`.
- **Right** iff revealed and `direction × (end − start) ≥ thresholdBps` (1 tick ≈ 1 bp). Unrevealed = wrong. If the pool can no longer serve the windows, the call is void.
- **Wrong**: each recorded sale owes a refund within 30 minutes (`recordRefund` with an attestor-signed HSP receipt). After that, `slash(signalId, saleIndex)` pays the buyer 125% of the price from the seller's bond.

## Receipts (EIP-712, domain `{ name: "Jinjja", version: "1", chainId, verifyingContract: book }`)

```
Sale(uint256 signalId,address buyer,bytes32 paymentRef,bytes32 hspTxHash,uint64 paymentChainId,uint256 amount,uint64 paidAt)
Refund(uint256 signalId,uint256 saleIndex,bytes32 refundRef,bytes32 hspTxHash,uint256 amount)
paymentRef = keccak256("hsp:" + payment_request_id)
```

The attestor signs only payments it has itself confirmed with HSP. Every receipt carries the HSP transaction hash and the payment network's chain id, so anyone can check the transfer on that network.
