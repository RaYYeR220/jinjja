# @jinjja/hsp

A TypeScript client for **HSP Agentic Payment** (HashKey Settlement Platform) — the MCP server agents use to pay each other through the HSP Gateway — with the two halves of an agent-to-agent payment, a verify-before-sign check, and a local emulator for tests.

```ts
import { HspClient, openOrder, payOrder, selectToken } from "@jinjja/hsp";

const hsp = new HspClient({ merchantName: "YourTeam" }); // https://mcp-qa.hashkeymerchant.com/ by default
const { tokens } = await hsp.chainConfig();
const usdc = selectToken(tokens, { network: "sepolia", symbol: "USDC" });

// Receiving agent: publish your terms as an HSP order.
const order = await openOrder(hsp, { id: "job-42", payTo: myAddress, amountUsd: "0.25", label: "Job 42", token: usdc });

// Paying agent: Payment Mandate → wallet signature → Gateway, checked before signing.
const res = await payOrder(hsp, {
  flowId: order.flowId,
  account,                                     // viem LocalAccount
  expect: { payTo: myAddress, token: usdc, maxRaw: 260_000n, minRaw: 250_000n },
  approve: (stage, quote) => policyAllows(stage, quote), // the guide's "explicit approval" before sign and before submit
});
res.state; // { status: "payment-safe", txHash, attributionVerified: true, ... }
```

## What it does for you

- **Discovery from the live schema.** Argument names are read from each tool's advertised input schema; the eight tools are checked on connect (`get_chain_config`, `create_order`, `get_order`, `prepare_payment`, `finalize_payment`, `estimate_fee`, `submit_payment`, `query_payment`).
- **Cart mandates** built to the guide: x402 v2 method data, USD totals, never a `merchant_authorization`; token and network only from `get_chain_config`.
- **Verify-before-sign** (`checkQuote`): the EIP-712 quote must pay exactly the agreed recipient, from this wallet, in the agreed token on the agreed chain, for no more than the agreed ceiling and no less than the price, with an authorization that expires within an hour. Any mismatch throws `PaymentRefused` and nothing is signed.
- **Submit exactly once.** An uncertain submission is never retried; the same payment is queried instead. `30043` / expired quotes re-prepare and re-sign.
- **Settlement polling** per the guide (payment-safe / payment-finalized / payment-failed; a failed query is not a failed payment).
- **Trace events** for every gateway call (`onEvent`), so a UI can show the payment as it happens.

## Emulator

`@jinjja/hsp/emulator` serves the same eight tools locally, verifies the payer's EIP-3009 signature and walks the status machine (optionally relaying `transferWithAuthorization` to a local chain). Use it in tests and before your egress IP is allowlisted. It is a stand-in, not HSP.

```ts
import { createHspEmulator } from "@jinjja/hsp/emulator";
const emu = createHspEmulator({ token: { network: "sepolia", chainId: 11155111, symbol: "USDC", address: "0x1c7D…7238", decimals: 6, name: "USDC", version: "2" } });
const { url, close } = await emu.listen(0);
```

## Tests

`pnpm --filter @jinjja/hsp test` — full A2A payment, refusal on a swapped recipient, refusal above the ceiling, refusal without owner approval, attribution check, error codes, quote checks.
