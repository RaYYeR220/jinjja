# Jinjja contracts: security review notes

Scope: `src/JinjjaBook.sol`, `src/JinjjaVault.sol`, `src/JinjjaVaultFactory.sol`, `src/libraries/TwapMath.sol`,
`src/libraries/TickMath.sol` (reduced port of Uniswap v4-core `TickMath`, MIT), `src/interfaces/*`.
Target chain: HSK Chain mainnet (177), HSKSwap (Uniswap V3 fork), USDT `0xF1B5…9029` (6 decimals, no hooks).

Method: a bug-class sweep (oracle and TWAP manipulation, self-referential accounting, rounding, signatures and
replay, access control, reentrancy and callbacks, griefing and liveness, boundary values), checked against unit,
fuzz and stateful invariant tests with mocks, and fork tests against live HSK Chain state (real pools, real
SwapRouter02, real USDT). Every finding below has a regression test.

## Trust model

| Actor | Can do | Cannot do |
| --- | --- | --- |
| Book owner | Add markets (pool, orientation, TWAP window) until ownership is renounced | Change or remove a market, touch bonds, signals or sales |
| Attestor key (immutable) | Sign Sale and Refund receipts | Move bonds directly. A compromised key can record fake sales (later slashable to fake buyers on wrong calls) or fake refunds (unlocking bond early). Rotation means a new book. |
| Seller operator | Commit, deposit and withdraw free bond, edit payout and agent URI | Withdraw locked bond, commit a second open call on the same market |
| Anyone | Record attested receipts, reveal with the preimage, anchor, resolve, slash after the refund window, stop out a vault position past its stop | Forge receipts or change an outcome |
| Vault owner | Set risk within immutable hard caps, pause the agent, change the agent, withdraw | Loosen any limit past the hard caps |
| Vault agent | `buy` and `sell` within the limits | Withdraw, change limits, trade while paused |

The only price source is each HSKSwap pool's own `observe()` accumulator. No external oracle is used.

## Findings and fixes

### F-1 (Medium, fixed): a seller could force a wrong call to VOID by overwriting the pool's observation ring
`resolve` reads the start window `[saleEnd − w, saleEnd]` and the end window from one `observe()` call, and a
reverting `observe()` makes the call VOID (all bond unlocked, no refunds owed). The three HSKSwap pools keep 240
observations, and HSK Chain produces a block every 2 s. A pool only writes an observation when a swap changes
the tick, so 240 tick-crossing swaps in 240 different blocks after sale end push the start window out of the
ring. With a horizon of at least 10 minutes (300 blocks) there is always room to do that before `resolveAt`.
A seller holding a losing call could therefore turn WRONG into VOID and skip every refund.

Fix: `anchorStart(signalId)`, callable by anyone from sale end, stores the start TWAP early; `resolve` then
reads only the end window. The anchored value is the same number `resolve` would have computed, so anchoring
cannot change an outcome, only its availability. Fork test `test_fork_book_historyOverwriteVoidsUnlessAnchored`
runs the attack on the live WHSK/USDT pool: 240 alternating tick-crossing swaps of 100 USDT rewrite the whole
ring (measured attacker cost: about 71.9 USDT in pool fees and price impact, plus about 30M gas for the 240
swaps), the unanchored call resolves VOID and the anchored one resolves normally.

Residual: see R-2 (timing service level for anchoring and resolving).

### F-2 (Medium, fixed): TWAP lag gave a free move to calls committed right after a jump
With a sale window shorter than the TWAP window, the start TWAP averaged up to 240 s of prices from before the
commit. After a sharp move the trailing average lags spot, so a seller could commit in the direction of a move
that had already happened and be judged right on a flat price afterwards, inflating its record with no
predictive skill.

Fix: `commit` requires `saleWindow >= market.twapWindow` (300 s on all three markets). The start window then
lies entirely after the commit. Tests: `test_commit_saleWindowMustCoverTwapWindow`,
`test_resolve_preCommitJumpGivesNoFreeMove`.

### F-3 (Low, fixed): a copied commit hash could block a seller's commit
Commit hashes were unique across the whole book. Anyone watching a pending `commit` could submit the same hash
first from their own seller (price 1 unit, one sale) and make the honest commit revert. Since the preimage
binds the operator, a copied hash can never be revealed by anyone else, so uniqueness only needs to hold per
seller.

Fix: `commitHashUsed` is keyed by seller. Test: `test_commit_copiedHashCannotBlockTheSeller`.

### F-4 (Low, fixed): out-of-gas inside `observe()` could be read as missing history
`resolve` wraps `observe()` in try/catch and treats a revert as VOID. A caller could pick a gas limit that makes
`observe()` run out of gas while the remaining 1/64 finishes the VOID branch. The catch branch now treats a
revert without returndata (what an out-of-gas callee produces) as a failure and reverts with `ObserveFailed`;
only a revert with a reason (a V3 pool's `"OLD"`) voids the call. Test: `test_resolve_emptyRevertIsNotVoid`.

### F-5 (Info, by design): slash cover is sized from the advertised price
Each sale slot reserves `price * 125 / 100` at commit. A sale recorded with `amount > price` is refundable in
full (`recordRefund` requires `amount >= sale.amount`), but a slash pays the reserved cover, `price * 1.25`, not
`amount * 1.25`, because the bond reserved for that slot is all that is guaranteed to exist. Paying the larger
figure would draw on bond reserved for other calls. Test: `test_slash_overpaidSaleIsCoveredAtPrice`. Total lock
is `cover * maxSales`, which equals `price * maxSales * 1.25` exactly whenever `price` is a multiple of 4 units
and is otherwise lower by under `maxSales` units.

### F-6 (Design change): stop-outs run while the vault is paused
Pause is the owner's kill switch for the agent's discretionary trades. A stop-out only reduces risk, so
`stopOut` stays callable by anyone while paused; `buy` and `sell` are blocked. Tests:
`test_stopOut_runsWhilePaused`, `test_stopOut_whilePausedStillNeedsStopLevel`.

### F-7 (Low, fixed): a dust buy could open a zero-size position
A buy small enough to return 0 tokens would record cost with no amount and divide by zero in the entry-tick
weighting on the next buy. `buy` now reverts with `ZeroAmount` when the swap returns nothing.

## Residual risks and operating requirements

- **R-1 TWAP manipulation economics.** Outcomes, vault valuation, stop levels and the daily breaker all read the
  pools' 5-minute TWAPs. Moving a TWAP means holding the pool off-price for 300 s against arbitrage. On
  WHSK/USDT (about $837k TVL) a 5,000 USDT swap moved the tick by 237 ticks (about 2.4%) on the fork; WETH/USDT
  and WBTC/USDT hold about a tenth of that liquidity, so per-call prices, maxSales and vault caps on those
  markets should stay small. The HSK Chain sequencer orders transactions, which also bounds how freely an
  attacker can keep arbitrageurs out.
- **R-2 Keeper service level.** With 240 observations and 2 s blocks, the start window can be overwritten
  about 180 s after sale end, and the end window about 180 s after `resolveAt`. The keeper (or any buyer, who has
  the incentive) must call `anchorStart` within that time after sale end and `resolve` within that time after
  `resolveAt`. Anyone can raise a pool's `observationCardinalityNext`; growing the three pools to 1,000 slots
  (about 17M gas each, roughly 8.4 HSK at 500 gwei) stretches both limits to about 28 minutes.
- **R-3 Attestor.** The attestor is a trusted relay for "the HSP payment happened". Every receipt carries the
  payment-network tx hash and chain id, so anyone can audit it, but the book cannot verify them. Signatures are
  EIP-712 with the book's address and chain id in the domain; references are single-use.
- **R-4 Sales must be recorded before resolution.** `recordSale` requires the signal to be open. The minimum
  horizon gives 10 minutes after the last possible payment. Payments accepted off-chain beyond `maxSales` cannot be
  recorded and are not covered by the bond.
- **R-5 Seller identities are cheap.** "One open call per (seller, market)" stops a single seller from selling
  both directions at once, not two sellers controlled by one party. Both records stay public, and the wrong side
  still owes refunds or gets slashed.
- **R-6 Agent key compromise (vault).** Every agent trade is floored at TWAP minus `maxSlippageBps`, so one trade
  can lose at most the pool fee plus that slippage. Buys are rate limited and stop once the daily NAV breaker
  trips, so churn losses are bounded by `maxDailyLossBps` of NAV plus one trade. A compromised agent can still
  sandwich its own vault up to the floor on every allowed buy.
- **R-7 Vault liveness.** NAV (and the first-trade-of-day snapshot that sells also take) needs every held asset's
  pool to serve a 300 s TWAP. With 240 observations and 2 s blocks that window cannot be starved; a pool with a
  tiny observation ring could block trading until it is grown.
- **R-8 Breaker accounting.** The daily breaker compares TWAP NAV with the NAV at the day's first trade. USDT
  sent to the vault counts as a gain for the day; an owner withdrawal clears the snapshot so the next trade
  re-snapshots instead of reading the withdrawal as a loss.
- **R-9 Market curation.** Until `renounceOwnership`, the book owner can add any contract as a market's pool. A
  fake pool controls outcomes on that market only; existing markets cannot change. The deploy script reads
  token order, pairing and fee from each pool before adding it.
- **R-10 Factory provenance.** `isVault` only proves a vault came from the factory. The factory accepts any asset
  list whose pools pass the pairing check, so integrators should read a vault's assets, not just `isVault`.

## Checked and not an issue

- Reentrancy: the bond token and assets have no transfer hooks; the book follows checks-effects-interactions
  and its only other external call is a `view` `observe()` (STATICCALL). Vault trade, stop-out and withdraw
  functions carry a transient-storage reentrancy guard (TSTORE/TLOAD confirmed on HSK Chain), and router
  approvals are set to the exact amount per swap, so no standing allowance is left behind.
- Donations: the book never reads its own token balance; locked and bond are internal counters (invariant:
  token balance equals the sum of bonds). Vault positions are tracked internally; donated assets are ignored,
  donated USDT is real value.
- Rounding: TWAP mean ticks round toward negative infinity like Uniswap's `OracleLibrary`; cover and lock use
  the same `cover` value at commit, refund and slash, so the reservation always returns to exactly zero
  (stateful invariant `locked == Σ outstanding reservations`).
- Replay: Sale and Refund digests bind the signal, sale index, buyer, amount, payment references, payment tx
  hash and payment chain; `paymentRef` and `refundRef` are single-use; OpenZeppelin ECDSA rejects malleable
  signatures.
- Orientation: all three live pools have the asset as token0 and USDT as token1 (read on the fork); the code
  negates ticks for base-is-token1 markets and both orientations are unit-tested.
- Bounds: sale window, horizon, threshold, max sales, TWAP window and every vault limit are range-checked;
  `setRisk` cannot exceed the immutable hard caps (stateful invariant).
