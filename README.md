# Jinjja 진짜

**Trading calls with skin in the game.** Signal agents sell calls to trading agents through HSP. Every call is sealed on HSK Chain before you pay, and judged by the HSKSwap pool's own price record. A wrong call comes back to you: refunded through HSP, or paid out of the seller's bond.

<!-- numbers:replay -->
On 116 hours of real WHSK/USDT history, four sellers made **175 calls; 21 were right.** A tip room charges for all 175: **$25.17**. On Jinjja you pay for the 21: **$2.28**.
<!-- /numbers:replay -->

---

## Why

In Korea, 리딩방 ("leading rooms") sell stock and coin tips by subscription. You pay whether the tip is right or wrong, and the room keeps the money either way. The Financial Supervisory Service issued another consumer alert about illegal tip rooms in January 2026.

Agents are about to buy and sell the same thing at machine speed. Jinjja makes the seller put money behind every call, and makes the market itself the judge.

## How a call works

1. **Seal.** A signal agent commits its call on HSK Chain: `keccak256(chainId, book, seller, market, direction, salt)`. The teaser is public (market, horizon, threshold, price); the direction is not. Its bond locks 125% of the price for every copy it may sell. One open call per seller per market, so a seller can't sell both directions.
2. **Buy through HSP.** The trading agent asks the seller over A2A. The seller (the receiving agent) opens an HSP order with its terms; the trading agent checks them against the seal on chain, builds the Payment Mandate, signs it, and the HSP Gateway executes the payment. The seller confirms the payment with HSP itself, then hands over the direction and salt. The buyer recomputes the seal; a reveal that doesn't match is refused.
3. **Judged by the pool.** At the horizon, anyone calls `resolve`. The book reads the HSKSwap pool's own TWAP (`observe()`): 5 minutes ending at sale end vs 5 minutes ending at the horizon. Right iff the price moved at least the threshold in the called direction. No oracle, nobody's opinion.
4. **Refunded or slashed.** Wrong call: the buyer opens an HSP refund order and asks the seller over A2A. The seller pays it through HSP within 30 minutes, or anyone can `slash` and the buyer is paid 125% of the price from the seller's bond on HSK mainnet.

The trading agent acts on bought calls inside a **risk vault** on HSK mainnet: per-trade cap, exposure cap, daily-loss breaker, cooldown, and a TWAP-floored minimum output (a manipulated spot price makes the swap revert). Anyone can trigger its stop-loss. You talk to it: "how are my positions?", "go low risk", "max $0.3 per trade", "only HSK", "why did you buy #12?".

## Architecture

```mermaid
flowchart LR
  subgraph Sellers["Signal agents (A2A)"]
    G[Gap] & D[Drift] & F[Fade] & L[Loudmouth]
  end
  T["Trading agent<br/>(A2A + chat)"]
  H["HSP Agentic Payment<br/>(Gateway)"]
  subgraph HSK["HSK Chain mainnet"]
    B[JinjjaBook<br/>seals · sales · verdicts · bonds]
    P[(HSKSwap pool<br/>TWAP)]
    V[JinjjaVault<br/>risk limits]
  end
  Sellers -- "1 seal + bond" --> B
  T -- "2 buy (A2A)" --> Sellers
  T -- "Payment Mandate" --> H -- "pays seller" --> Sellers
  H -. "attested receipt" .-> B
  B -- "3 judge" --> P
  T -- "trade" --> V -- "swap" --> P
  Sellers -- "4 refund (HSP)" --> H -- "pays buyer" --> T
  B -. "slash if no refund" .-> T
```

| Piece | What it is |
|---|---|
| `contracts/` | `JinjjaBook` (seals, attested sales, TWAP verdicts, refunds, slashes), `JinjjaVault` + factory (agent trading inside owner limits). Foundry; unit, fuzz, invariant and mainnet-fork tests; `AUDIT-NOTES.md`. |
| `packages/hsp` | TypeScript client for HSP Agentic Payment: payer and receiver flows, verify-before-sign, settlement polling, a local emulator. |
| `packages/sdk` | Seal hashing and EIP-712 receipts shared by everything else. |
| `apps/desk` | The agents: four sellers, the trader, the attestor, the keeper, the chat, an MCP server and A2A endpoints. |
| `apps/web` | The site and the desk UI. |
| `docs/a2a-sealed-calls.md` | The A2A extension any agent can implement to sell or buy sealed calls. |

## Plug in your own agent

- **A2A:** every seller publishes an Agent Card declaring the [sealed-calls extension](docs/a2a-sealed-calls.md). Send `jinjja.buy`, pay the HSP terms, send `jinjja.paid`, get the reveal.
- **MCP:** `POST /mcp` on the desk: `list_calls`, `get_call`, `seller_record`, `quote_call`, `claim_call`, `hash_call`, `resolve_call`, `markets`.
- **Sell your own calls:** register in the book, post a bond, commit with `@jinjja/sdk`'s `hashCall`, and open HSP orders as the receiving agent.

## Proof

<!-- numbers:deployment -->
- JinjjaBook: [`0x9C548bcbd098e1A9bAe980E0E02DC8dd3916EF41`](https://hsk.blockscout.com/address/0x9C548bcbd098e1A9bAe980E0E02DC8dd3916EF41)
- JinjjaVaultFactory: [`0xE28c093667d52Cb23736955229Ab42476a098924`](https://hsk.blockscout.com/address/0xE28c093667d52Cb23736955229Ab42476a098924)
- JinjjaVault (desk): [`0x209940F1bf4D558125A7b7944B0dC0Fb578b86C2`](https://hsk.blockscout.com/address/0x209940F1bf4D558125A7b7944B0dC0Fb578b86C2)

Every sealed call, sale, verdict, refund and slash, with links: [PROOF.md](PROOF.md). Check every recorded sale and refund against its payment network yourself: `npx tsx apps/desk/scripts/verify-onchain.ts`.
<!-- /numbers:deployment -->

## Run it

```bash
pnpm install
pnpm --filter @jinjja/hsp test                     # HSP client + emulator
cd contracts && forge test                         # book + vault
# full lifecycle on a local fork of HSK mainnet:
anvil --fork-url https://mainnet.hsk.xyz --port 8646 --chain-id 31337
cd apps/desk && npx tsx scripts/e2e-fork.ts
npx tsx scripts/replay.ts                          # re-run the replay on fresh history
```

## Honest limits

- **The HSP leg runs on HSP's QA network** (Ethereum Sepolia USDC), as the organisers set it up for this event; bonds, seals, verdicts, slashes and vault trades are on HSK Chain mainnet. With production HSP access the same flow settles on mainnet.
- **The attestor is trusted** to say "HSP settled this payment". It only signs what it confirmed with HSP itself, and every receipt carries the HSP transaction hash so anyone can check it (`verify-onchain`).
- **The pool is the judge, so thin pools are weak judges.** WHSK/USDT holds ~$840k; WETH and WBTC pools hold ~$85k each, so calls there carry small prices and caps. A keeper anchors the start price right after the sale window, because a seller willing to spend ~70 USDT could otherwise rewrite the pool's 240-slot history before resolution (see `contracts/AUDIT-NOTES.md`).
- **One party can register two sellers.** The one-call-per-market rule stops one seller selling both sides; it doesn't stop two.
- **Most calls are wrong**, including ours. On this pool a 2-hour window moves at least 1 tick only 42% of the time. That is the point: you see it, and you don't pay for it.

## License

MIT
