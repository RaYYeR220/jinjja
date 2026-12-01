// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {JinjjaVault} from "../../src/JinjjaVault.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {MockV3Pool} from "../mocks/MockV3Pool.sol";

/// @notice Drives a vault with random agent trades, owner risk changes, pauses, spot pushes (sandwich-like,
/// same block) and time. Every successful trade is checked against the limits in force when it was sent.
contract VaultHandler is Test {
    JinjjaVault public immutable vault;
    MockERC20[2] public tokens;
    MockV3Pool[2] public pools;
    address public immutable owner;
    address public immutable agent;

    // ghosts: a successful trade that breaks a limit flips one of these
    bool public sizeBreached;
    bool public cooldownBreached;
    bool public breakerBreached;
    bool public exposureBreached;
    bool public pauseBreached;
    bool public stopBreached;
    bool public allowBreached;

    uint256 public buys;
    uint256 public sells;
    uint256 public stops;
    uint256 public rejected;

    constructor(
        JinjjaVault vault_,
        MockERC20 t0,
        MockERC20 t1,
        MockV3Pool p0,
        MockV3Pool p1,
        address owner_,
        address agent_
    ) {
        vault = vault_;
        tokens[0] = t0;
        tokens[1] = t1;
        pools[0] = p0;
        pools[1] = p1;
        owner = owner_;
        agent = agent_;
    }

    function buy(uint256 assetSeed, uint256 usdtIn) external {
        uint8 id = uint8(assetSeed % 2);
        usdtIn = bound(usdtIn, 1e3, 120e6);
        JinjjaVault.Risk memory r = vault.getRisk();
        bool tripped = vault.breakerTripped();
        uint256 last = vault.lastTradeAt();
        bool paused = vault.paused();

        vm.prank(agent);
        try vault.buy(id, usdtIn, 0, 1) {
            buys++;
            if (usdtIn > r.maxTradeUsd) sizeBreached = true;
            if (vm.getBlockTimestamp() < last + r.minSecondsBetweenTrades) cooldownBreached = true;
            if (tripped) breakerBreached = true;
            if (paused) pauseBreached = true;
            if (r.allowedAssets & (1 << id) == 0) allowBreached = true;
            if (vault.exposure() * 10_000 > vault.nav() * r.maxExposureBps) exposureBreached = true;
        } catch {
            rejected++;
        }
    }

    function sell(uint256 assetSeed, uint256 fraction) external {
        uint8 id = uint8(assetSeed % 2);
        uint256 held = vault.getPosition(id).amount;
        if (held == 0) return;
        uint256 amount = held * bound(fraction, 1, 100) / 100;
        if (amount == 0) return;
        bool paused = vault.paused();
        vm.prank(agent);
        try vault.sell(id, amount, 0, 2) {
            sells++;
            if (paused) pauseBreached = true;
        } catch {
            rejected++;
        }
    }

    function stopOut(uint256 assetSeed) external {
        uint8 id = uint8(assetSeed % 2);
        JinjjaVault.Position memory p = vault.getPosition(id);
        if (p.amount == 0) return;
        int24 twap = vault.twapTick(id);
        try vault.stopOut(id) {
            stops++;
            // stop level 5%: 1.0001^-513 < 0.95 < 1.0001^-512
            if (int256(twap) - int256(p.entryTick) > -513) stopBreached = true;
        } catch {
            rejected++;
        }
    }

    function pushSpot(uint256 assetSeed, int24 tick) external {
        // spot moves within the current block only; the TWAP catches up as time passes
        pools[assetSeed % 2].setTick(int24(bound(tick, -1200, 1200)));
    }

    function warp(uint256 secs) external {
        vm.warp(vm.getBlockTimestamp() + bound(secs, 30, 3 hours));
    }

    function setRisk(uint96 trade, uint16 exp, uint16 loss, uint32 cd, uint16 slip, uint8 allowed) external {
        JinjjaVault.HardCaps memory c = vault.hardCaps();
        JinjjaVault.Risk memory r = JinjjaVault.Risk({
            maxTradeUsd: uint96(bound(trade, 1e6, c.maxTradeUsd)),
            maxExposureBps: uint16(bound(exp, 1000, c.maxExposureBps)),
            maxDailyLossBps: uint16(bound(loss, 50, c.maxDailyLossBps)),
            minSecondsBetweenTrades: uint32(bound(cd, c.minSecondsBetweenTrades, 3600)),
            maxSlippageBps: uint16(bound(slip, 30, c.maxSlippageBps)),
            stopLossBps: c.stopLossBps,
            allowedAssets: uint8(allowed % 3 + 1)
        });
        vm.prank(owner);
        vault.setRisk(r);
    }

    function togglePause(uint256 seed) external {
        bool paused = vault.paused();
        if (!paused && seed % 3 != 0) return; // pause less often than unpause
        vm.prank(owner);
        if (paused) vault.unpause();
        else vault.pause();
    }
}
