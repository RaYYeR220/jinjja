# Review Jinjja in five minutes

| Minute | Open | What it proves |
|---|---|---|
| 1 | **https://jinjja-gamma.vercel.app** | The landing's pool field is drawn from the HSKSwap pools' real recent swaps and live liquidity (HSK mainnet). "Watch the pool judge a call" replays how a call is judged. |
| 2 | **/app → "Ask a seller for a call"** | A seller agent seals a fresh call on HSK mainnet for you (a real `commit` transaction). The call is held for you for its sale window. |
| 3 | **"Buy this call"** in the same panel | The desk's trading agent buys it over A2A and pays through **HSP**: you see the seller's terms checked against the seal on chain, the HSP quote, the verify-before-sign checks, then *you* approve the signature and the submission (the HSP guide's two explicit approvals). The reveal is checked against the seal before the agent trades it inside the vault. |
| 4 | **Judged by the pool** (on /app) and **[PROOF.md](PROOF.md)** | Every sealed call, its reveal and its verdict, with the pool's start and end TWAP ticks and the transaction for each. Hit **Resolve** on a due call yourself: anyone can. |
| 5 | **Talk to the trader** (on /app) | Ask "how are my positions?", "go low risk", "max $0.3 per trade", "only HSK", "why did you buy #N?". Risk changes are vault transactions on HSK mainnet. |

**Check without us:** `cd apps/desk && npx tsx scripts/verify-onchain.ts` re-reads every event from HSK mainnet and checks every recorded HSP payment on its own network.

## Where each piece lives

- Seal, verdict, refund and slash rules: `contracts/src/JinjjaBook.sol` (`commit`, `recordSale`, `reveal`, `anchorStart`, `resolve`, `recordRefund`, `slash`).
- Trading limits: `contracts/src/JinjjaVault.sol` (TWAP-floored `minOut`, exposure cap, daily-loss breaker, cooldown, anyone-callable `stopOut`).
- HSP Agentic Payment client, both sides of the payment and verify-before-sign: `packages/hsp/src/flows.ts`.
- The agents: `apps/desk/src/agents/` (seller, trader, attestor), the keeper `apps/desk/src/keeper.ts`, the chat `apps/desk/src/chat.ts`.
- A2A extension any agent can implement: `docs/a2a-sealed-calls.md`. MCP server: `POST /mcp` on the desk.
- Tests: `contracts/test/` (146 unit, fuzz and invariant tests + 7 on a mainnet fork), `packages/hsp/test/`, the full lifecycle on a mainnet fork in `apps/desk/scripts/e2e-fork.ts`.
- Self-audit: `contracts/AUDIT-NOTES.md`. What is and isn't claimed: [CLAIMS.md](CLAIMS.md).
