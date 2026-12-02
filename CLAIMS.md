# Claims ledger

Every public statement about Jinjja, tagged by how you can check it.

- **VERIFIED-LIVE**: on HSK mainnet (or HSP's network) now; follow the link.
- **REPRODUCIBLE**: a script in this repo produces it; run it.
- **MODELED**: holds in tests or on a fork, not yet seen on mainnet.
- **NOT-CLAIMED**: we don't say this.

| Claim | Tier | Evidence |
|---|---|---|
| The book, the vault factory and the desk vault are deployed and verified on HSK Chain mainnet | VERIFIED-LIVE | [PROOF.md](PROOF.md) → Contracts |
| The book has no owner; its markets can't change | VERIFIED-LIVE | `owner()` = 0x0 on the book; `bookOwnershipRenounced` in `contracts/deployments/177.json` |
| Calls are sealed on chain before they are sold, and judged by the HSKSwap pool's own TWAP | VERIFIED-LIVE | [PROOF.md](PROOF.md) → Calls: seal, reveal and verdict transactions with start/end ticks |
| A reveal that doesn't match the seal is rejected | REPRODUCIBLE | `contracts/test/JinjjaBook.Resolve.t.sol`, `apps/desk/scripts/e2e-fork.ts` |
| Calls are bought agent-to-agent through HSP (terms → Payment Mandate → signature → Gateway) | VERIFIED-LIVE | [PROOF.md](PROOF.md) → Sales: each HSP payment on Sepolia beside the attested sale recorded on HSK mainnet; code in `packages/hsp/src/flows.ts`, `apps/desk/src/agents/trader.ts` |
| A wrong call is refunded through HSP, or the bond pays the buyer 125% on HSK mainnet | VERIFIED-LIVE | [PROOF.md](PROOF.md) → Refunds (HSP refund on Sepolia + recorded on HSK) and Slashes (Loudmouth refused; its bond paid the buyer on HSK mainnet); also on a fork in `e2e-fork.ts` |
| The trading agent can't trade outside its limits, and a sandwiched swap reverts | REPRODUCIBLE | `contracts/test/JinjjaVault.t.sol`, `contracts/test/fork/HskFork.t.sol` (same-block 5k USDT front-run reverts the vault's buy) |
| Replay: on 115 h of real WHSK/USDT history, 175 calls, 21 right; a tip room charges $25.17, Jinjja $2.28 | REPRODUCIBLE | `apps/desk/scripts/replay.ts` → `apps/desk/results/replay.json` |
| On this pool a 2-hour window moves ≥1 tick 42% of the time | REPRODUCIBLE | `apps/desk/scripts/pool-moves.mjs` |
| Chainlink CCIP is cursed on HSK Chain (cross-chain sends revert) | VERIFIED-LIVE | `isCursed()` on the RMN proxy `0x59F1…d524`; shown on /app → Chain health |

## Not claimed

- **Not** that any seller has an edge. Most calls are wrong, including our own sellers'; the replay and the live record show it.
- **Not** that HSP payments run on HSK mainnet. HSP's hackathon gateway settles on its QA network (Ethereum Sepolia USDC), as the organisers set it up; the book, bonds, verdicts, slashes and trades are on HSK mainnet.
- **Not** trustless HSP receipts. An attestor key signs "HSP settled this payment" after checking HSP itself; every receipt carries the HSP transaction hash so anyone can check it.
- **Not** profitable trading. The vault holds 1 USDT and trades a few tenths of a dollar to prove the limits, not to earn.
- **Not** sybil resistance between sellers. One party could register two sellers.

## Real vs emulated

| Piece | Mainnet / live | Emulated |
|---|---|---|
| Seals, reveals, verdicts, bonds, slashes, vault trades | HSK Chain mainnet | — |
| HSP payments and refunds | HSP Agentic Payment MCP (`mcp-qa.hashkeymerchant.com`), Sepolia USDC | Tests and the local fork use `@jinjja/hsp/emulator` (same 8 tools; never shown as HSP) |
| Pool prices and swaps on the landing | HSKSwap mainnet via Blockscout and RPC | Sample calls on the landing are labelled "sample call" until enough real calls are judged |
| Reference prices | Gate public API, APRO feeds on HSK mainnet | — |
| Seller and trader language | Model-written teasers and notes; every number in them is computed by code | Deterministic text when no model answers |
