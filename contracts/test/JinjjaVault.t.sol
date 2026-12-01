// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {JinjjaVault} from "../src/JinjjaVault.sol";
import {ISwapRouter02} from "../src/interfaces/ISwapRouter02.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockV3Pool} from "./mocks/MockV3Pool.sol";
import {VaultBase} from "./VaultBase.sol";

contract JinjjaVaultConfigTest is VaultBase {
    function _deploy(JinjjaVault.HardCaps memory caps, JinjjaVault.Asset[] memory assets) internal {
        new JinjjaVault(owner, agent, IERC20(address(usdt)), ISwapRouter02(address(router)), caps, assets);
    }

    function test_constructor_initialRiskEqualsCapsWithAllAssets() public view {
        JinjjaVault.Risk memory r = vault.getRisk();
        assertEq(r.maxTradeUsd, 100e6);
        assertEq(r.maxExposureBps, 5000);
        assertEq(r.maxDailyLossBps, 1000);
        assertEq(r.minSecondsBetweenTrades, 60);
        assertEq(r.maxSlippageBps, 100);
        assertEq(r.stopLossBps, 500);
        assertEq(r.allowedAssets, 3);
        assertEq(vault.assetCount(), 2);
        assertEq(vault.owner(), owner);
        assertEq(vault.agent(), agent);
    }

    function test_constructor_rejectsZeroAgent() public {
        vm.expectRevert(JinjjaVault.ZeroAddress.selector);
        new JinjjaVault(
            owner, address(0), IERC20(address(usdt)), ISwapRouter02(address(router)), _caps(), _assets()
        );
    }

    function test_constructor_rejectsNoAssetsAndTooMany() public {
        vm.expectRevert(JinjjaVault.InvalidAssetCount.selector);
        _deploy(_caps(), new JinjjaVault.Asset[](0));

        JinjjaVault.Asset[] memory many = new JinjjaVault.Asset[](9);
        vm.expectRevert(JinjjaVault.InvalidAssetCount.selector);
        _deploy(_caps(), many);
    }

    function test_constructor_rejectsPoolNotPairedWithUsdt() public {
        JinjjaVault.Asset[] memory a = _assets();
        a[0].pool = address(pool1); // pool of the other asset
        vm.expectRevert(abi.encodeWithSelector(JinjjaVault.InvalidAsset.selector, 0));
        _deploy(_caps(), a);
    }

    function test_constructor_rejectsWrongOrientation() public {
        JinjjaVault.Asset[] memory a = _assets();
        a[1].baseIsToken0 = true;
        vm.expectRevert(abi.encodeWithSelector(JinjjaVault.InvalidAsset.selector, 1));
        _deploy(_caps(), a);
    }

    function test_constructor_rejectsWrongFee() public {
        JinjjaVault.Asset[] memory a = _assets();
        a[0].fee = 500;
        vm.expectRevert(abi.encodeWithSelector(JinjjaVault.InvalidAsset.selector, 0));
        _deploy(_caps(), a);
    }

    function test_constructor_rejectsDuplicateAsset() public {
        JinjjaVault.Asset[] memory a = new JinjjaVault.Asset[](2);
        a[0] = _assets()[0];
        a[1] = _assets()[0];
        vm.expectRevert(abi.encodeWithSelector(JinjjaVault.InvalidAsset.selector, 1));
        _deploy(_caps(), a);
    }

    function test_constructor_rejectsUsdtAsAsset() public {
        MockV3Pool weird = new MockV3Pool(address(usdt), address(usdt), 3000, 0);
        JinjjaVault.Asset[] memory a = new JinjjaVault.Asset[](1);
        a[0] = JinjjaVault.Asset({token: address(usdt), pool: address(weird), fee: 3000, baseIsToken0: true});
        vm.expectRevert(abi.encodeWithSelector(JinjjaVault.InvalidAsset.selector, 0));
        _deploy(_caps(), a);
    }

    function test_constructor_rejectsUnsafeCaps() public {
        JinjjaVault.HardCaps memory c = _caps();
        c.maxTradeUsd = 0;
        vm.expectRevert(JinjjaVault.InvalidCaps.selector);
        _deploy(c, _assets());

        c = _caps();
        c.maxExposureBps = 10_001;
        vm.expectRevert(JinjjaVault.InvalidCaps.selector);
        _deploy(c, _assets());

        c = _caps();
        c.maxDailyLossBps = 10_001;
        vm.expectRevert(JinjjaVault.InvalidCaps.selector);
        _deploy(c, _assets());

        c = _caps();
        c.maxSlippageBps = 1001;
        vm.expectRevert(JinjjaVault.InvalidCaps.selector);
        _deploy(c, _assets());

        c = _caps();
        c.stopLossBps = 0;
        vm.expectRevert(JinjjaVault.InvalidCaps.selector);
        _deploy(c, _assets());

        c = _caps();
        c.stopLossBps = 10_000;
        vm.expectRevert(JinjjaVault.InvalidCaps.selector);
        _deploy(c, _assets());
    }

    function test_setRisk_acceptsTighterValues() public {
        JinjjaVault.Risk memory r = JinjjaVault.Risk({
            maxTradeUsd: 5e6,
            maxExposureBps: 2000,
            maxDailyLossBps: 300,
            minSecondsBetweenTrades: 600,
            maxSlippageBps: 50,
            stopLossBps: 200,
            allowedAssets: 1
        });
        vm.expectEmit(address(vault));
        emit JinjjaVault.RiskSet(r);
        _setRisk(r);
        JinjjaVault.Risk memory got = vault.getRisk();
        assertEq(got.maxTradeUsd, 5e6);
        assertEq(got.minSecondsBetweenTrades, 600);
        assertEq(got.allowedAssets, 1);
    }

    function test_setRisk_rejectsAnythingLooserThanCaps() public {
        JinjjaVault.Risk memory r; // each case starts from a fresh copy of the current (valid) risk

        r = vault.getRisk();
        r.maxTradeUsd = 100e6 + 1;
        _expectInvalidRisk(r);
        r = vault.getRisk();
        r.maxExposureBps = 5001;
        _expectInvalidRisk(r);
        r = vault.getRisk();
        r.maxDailyLossBps = 1001;
        _expectInvalidRisk(r);
        r = vault.getRisk();
        r.minSecondsBetweenTrades = 59;
        _expectInvalidRisk(r);
        r = vault.getRisk();
        r.maxSlippageBps = 101;
        _expectInvalidRisk(r);
        r = vault.getRisk();
        r.stopLossBps = 501;
        _expectInvalidRisk(r);
        r = vault.getRisk();
        r.stopLossBps = 0;
        _expectInvalidRisk(r);
        r = vault.getRisk();
        r.allowedAssets = 4; // asset 2 does not exist
        _expectInvalidRisk(r);
    }

    function _expectInvalidRisk(JinjjaVault.Risk memory r) internal {
        vm.prank(owner);
        vm.expectRevert(JinjjaVault.InvalidRisk.selector);
        vault.setRisk(r);
    }

    function test_ownerOnlyControls() public {
        JinjjaVault.Risk memory r = vault.getRisk();
        bytes memory err = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent);
        vm.startPrank(agent);
        vm.expectRevert(err);
        vault.setRisk(r);
        vm.expectRevert(err);
        vault.pause();
        vm.expectRevert(err);
        vault.setAgent(agent);
        vm.expectRevert(err);
        vault.withdraw(address(usdt), 1, agent);
        vm.stopPrank();
    }

    function testFuzz_setRisk_withinCapsAlwaysAccepted(
        uint96 trade,
        uint16 exp,
        uint16 loss,
        uint32 cd,
        uint16 slip,
        uint16 sl
    ) public {
        JinjjaVault.Risk memory r = JinjjaVault.Risk({
            maxTradeUsd: uint96(bound(trade, 0, 100e6)),
            maxExposureBps: uint16(bound(exp, 0, 5000)),
            maxDailyLossBps: uint16(bound(loss, 0, 1000)),
            minSecondsBetweenTrades: uint32(bound(cd, 60, type(uint32).max)),
            maxSlippageBps: uint16(bound(slip, 0, 100)),
            stopLossBps: uint16(bound(sl, 1, 500)),
            allowedAssets: 3
        });
        _setRisk(r);
        assertEq(vault.getRisk().maxTradeUsd, r.maxTradeUsd);
    }
}

contract JinjjaVaultBuyTest is VaultBase {
    function test_buy_onlyAgent() public {
        vm.prank(stranger);
        vm.expectRevert(JinjjaVault.NotAgent.selector);
        vault.buy(0, 10e6, 0, 0);
    }

    function test_buy_executesWithTwapFloorAndTracksPosition() public {
        ISwapRouter02.ExactInputSingleParams memory p = ISwapRouter02.ExactInputSingleParams({
            tokenIn: address(usdt),
            tokenOut: address(ast0),
            fee: 3000,
            recipient: address(vault),
            amountIn: 100e6,
            amountOutMinimum: 99e6, // TWAP quote 100e6 less 1% max slippage
            sqrtPriceLimitX96: 0
        });
        vm.expectCall(address(router), abi.encodeCall(ISwapRouter02.exactInputSingle, (p)));
        vm.expectEmit(address(vault));
        emit JinjjaVault.Trade(0, true, 100e6, 99_700_000, 0, 7);
        uint256 out = _buy(0, 100e6);

        assertEq(out, 99_700_000);
        JinjjaVault.Position memory pos = vault.getPosition(0);
        assertEq(pos.amount, 99_700_000);
        assertEq(pos.costUsd, 100e6);
        assertEq(pos.entryTick, 0);
        assertEq(usdt.balanceOf(address(vault)), 900e6);
        assertEq(vault.nav(), 999_700_000);
    }

    function test_buy_agentMinOutAboveFloorWins() public {
        vm.prank(agent);
        vm.expectRevert(bytes("Too little received"));
        vault.buy(0, 100e6, 99_800_000, 0);
    }

    function test_buy_sandwichedSpotReverts() public {
        pool0.setTick(200); // spot pushed up 2% in the same block; the 5-minute TWAP has not moved
        vm.prank(agent);
        vm.expectRevert(bytes("Too little received"));
        vault.buy(0, 100e6, 0, 0);
    }

    function testFuzz_buy_spotDeviationBoundary(int24 spotTick) public {
        // Fill = 0.997 / 1.0001^spot of the TWAP quote; the 1% floor admits spot <= 70 ticks (hand-derived).
        spotTick = int24(bound(spotTick, -2000, 2000));
        pool0.setTick(spotTick);
        vm.prank(agent);
        if (spotTick > 70) vm.expectRevert(bytes("Too little received"));
        vault.buy(0, 10e6, 0, 0);
    }

    function test_buy_followsTwapOncePriceSettles() public {
        _settle(pool0, 200);
        uint256 out = _buy(0, 100e6);
        assertApproxEqAbs(out, 97_725_000, 5_000); // 99.7 / 1.0001^200
        assertEq(vault.getPosition(0).entryTick, 200);
    }

    function test_buy_weightsEntryTickByAmount() public {
        _buy(0, 100e6); // 99.7 at tick 0
        _settle(pool0, 1000);
        _buy(0, 100e6); // ~90.21 at tick 1000
        // (99.7 * 0 + 90.21 * 1000) / 189.91 = 475.0
        assertApproxEqAbs(vault.getPosition(0).entryTick, 475, 1);
        assertEq(vault.getPosition(0).costUsd, 200e6);
    }

    function test_buy_orientsBaseIsToken1() public {
        uint256 out = _buy(1, 100e6);
        assertEq(out, 99_700_000);
        pool1.setTick(-1000); // raw USDT-in-AST1 price down = AST1 up 1.0001^1000
        vm.warp(vm.getBlockTimestamp() + 300);
        assertEq(vault.twapTick(1), 1000);
        // 900 USDT + 99.7 AST1 * 1.10517
        assertApproxEqAbs(vault.nav(), 1_010_185_000, 5_000);
    }

    function test_buy_rejectsDisallowedAsset() public {
        JinjjaVault.Risk memory r = vault.getRisk();
        r.allowedAssets = 2;
        _setRisk(r);
        vm.prank(agent);
        vm.expectRevert(JinjjaVault.AssetNotAllowed.selector);
        vault.buy(0, 10e6, 0, 0);
    }

    function test_buy_rejectsUnknownAsset() public {
        vm.prank(agent);
        vm.expectRevert(JinjjaVault.UnknownAsset.selector);
        vault.buy(2, 10e6, 0, 0);
    }

    function test_buy_rejectsZeroAndOversize() public {
        vm.startPrank(agent);
        vm.expectRevert(JinjjaVault.ZeroAmount.selector);
        vault.buy(0, 0, 0, 0);
        vm.expectRevert(JinjjaVault.TradeTooLarge.selector);
        vault.buy(0, 100e6 + 1, 0, 0);
        vm.stopPrank();
    }

    function test_buy_dustThatBuysNothingReverts() public {
        // 1 unit in -> 0.997 out floors to 0: no zero-size position may be opened
        vm.prank(agent);
        vm.expectRevert(JinjjaVault.ZeroAmount.selector);
        vault.buy(0, 1, 0, 0);
    }

    function testFuzz_buy_sizeCap(uint256 usdtIn) public {
        usdtIn = bound(usdtIn, 1000, 300e6);
        vm.prank(agent);
        if (usdtIn > 100e6) {
            vm.expectRevert(JinjjaVault.TradeTooLarge.selector);
            vault.buy(0, usdtIn, 0, 0);
        } else {
            uint256 out = vault.buy(0, usdtIn, 0, 0);
            assertEq(out, usdtIn * 997 / 1000);
        }
    }

    function test_buy_cooldown() public {
        _buy(0, 10e6);
        vm.warp(T0 + 59);
        vm.prank(agent);
        vm.expectRevert(JinjjaVault.Cooldown.selector);
        vault.buy(0, 10e6, 0, 0);
        vm.warp(T0 + 60);
        _buy(0, 10e6);
    }

    function test_buy_cooldownCountsSells() public {
        _buy(0, 10e6);
        vm.warp(T0 + 100);
        _sell(0, 1e6); // sells are not rate limited ...
        vm.warp(T0 + 101);
        vm.prank(agent);
        vm.expectRevert(JinjjaVault.Cooldown.selector); // ... but they restart the buy cooldown
        vault.buy(0, 10e6, 0, 0);
    }

    function test_buy_exposureCapOnNav() public {
        // After k buys of 100: exposure 99.7k, NAV 1000 - 0.3k. k = 5 -> 49.9%, k = 6 -> 59.9% > 50%.
        for (uint256 k; k < 5; ++k) {
            _buy(0, 100e6);
            vm.warp(vm.getBlockTimestamp() + 60);
        }
        assertEq(vault.exposure(), 498_500_000);
        vm.prank(agent);
        vm.expectRevert(JinjjaVault.ExposureTooHigh.selector);
        vault.buy(1, 100e6, 0, 0); // the cap is across all assets
    }

    function test_buy_dailyLossBreakerBlocksBuysOnly() public {
        JinjjaVault.Risk memory r = vault.getRisk();
        r.maxDailyLossBps = 50;
        _setRisk(r);
        _buy(0, 100e6); // first trade of the day: day start NAV 1000
        assertEq(vault.dayStartNav(), 1000e6);
        _settle(pool0, -1054); // AST0 -10%: NAV ~ 989.7, below 995
        assertTrue(vault.breakerTripped());

        vm.prank(agent);
        vm.expectRevert(JinjjaVault.DailyLossLimit.selector);
        vault.buy(1, 10e6, 0, 0);

        _sell(0, 50e6); // sells still allowed

        vm.warp((vm.getBlockTimestamp() / 1 days + 1) * 1 days); // next UTC day
        assertFalse(vault.breakerTripped());
        _buy(1, 10e6);
        assertEq(vault.day(), vm.getBlockTimestamp() / 1 days);
    }

    function test_buy_blockedWhilePaused() public {
        vm.prank(owner);
        vault.pause();
        vm.prank(agent);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vault.buy(0, 10e6, 0, 0);
        vm.prank(owner);
        vault.unpause();
        _buy(0, 10e6);
    }
}

contract JinjjaVaultSellTest is VaultBase {
    function setUp() public override {
        super.setUp();
        _buy(0, 100e6); // 99.7 AST0, cost 100
    }

    function test_sell_partialReducesCostProRata() public {
        vm.expectEmit(address(vault));
        emit JinjjaVault.Trade(0, false, 49_850_000, 49_700_450, 0, 7);
        uint256 out = _sell(0, 49_850_000);
        assertEq(out, 49_700_450); // 49.85 * 0.997
        JinjjaVault.Position memory pos = vault.getPosition(0);
        assertEq(pos.amount, 49_850_000);
        assertEq(pos.costUsd, 50e6);
    }

    function test_sell_fullClearsPosition() public {
        _sell(0, 99_700_000);
        JinjjaVault.Position memory pos = vault.getPosition(0);
        assertEq(pos.amount, 0);
        assertEq(pos.costUsd, 0);
        assertEq(pos.entryTick, 0);
    }

    function test_sell_cannotExceedPosition() public {
        vm.prank(agent);
        vm.expectRevert(JinjjaVault.InsufficientPosition.selector);
        vault.sell(0, 99_700_001, 0, 0);
        vm.prank(agent);
        vm.expectRevert(JinjjaVault.ZeroAmount.selector);
        vault.sell(0, 0, 0, 0);
    }

    function test_sell_sandwichedSpotReverts() public {
        pool0.setTick(-200);
        vm.prank(agent);
        vm.expectRevert(bytes("Too little received"));
        vault.sell(0, 50e6, 0, 0);
    }

    function test_sell_allowedForDisallowedAsset() public {
        JinjjaVault.Risk memory r = vault.getRisk();
        r.allowedAssets = 2;
        _setRisk(r);
        _sell(0, 10e6);
    }

    function test_sell_onlyAgentAndNotPaused() public {
        vm.prank(stranger);
        vm.expectRevert(JinjjaVault.NotAgent.selector);
        vault.sell(0, 1e6, 0, 0);
        vm.prank(owner);
        vault.pause();
        vm.prank(agent);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vault.sell(0, 1e6, 0, 0);
    }
}

contract JinjjaVaultStopTest is VaultBase {
    function setUp() public override {
        super.setUp();
        _buy(0, 100e6); // entry tick 0, stop at -5% (tick <= -513)
    }

    function test_stopOut_notBeforeStopLevel() public {
        _settle(pool0, -512); // 1.0001^-512 = 0.95009
        vm.expectRevert(JinjjaVault.NotStopped.selector);
        vault.stopOut(0);
    }

    function test_stopOut_anyoneSellsWholePositionAtStop() public {
        _settle(pool0, -513); // 1.0001^-513 = 0.94999
        vm.expectEmit(true, true, false, false, address(vault));
        emit JinjjaVault.StopOut(0, stranger, 99_700_000, 0);
        vm.prank(stranger);
        uint256 out = vault.stopOut(0);
        assertApproxEqAbs(out, 94_431_000, 5_000); // 99.7 * 0.997 * 0.94999
        assertEq(vault.getPosition(0).amount, 0);
    }

    function test_stopOut_keepsTwapFloor() public {
        _settle(pool0, -600);
        pool0.setTick(-900); // spot crashes further within the block
        vm.expectRevert(bytes("Too little received"));
        vault.stopOut(0);
    }

    function test_stopOut_noPosition() public {
        vm.expectRevert(JinjjaVault.NoPosition.selector);
        vault.stopOut(1);
    }

    function test_stopOut_orientsBaseIsToken1() public {
        vm.warp(vm.getBlockTimestamp() + 60);
        _buy(1, 10e6);
        _settle(pool1, 600); // raw USDT price up = AST1 down ~5.8%
        vault.stopOut(1);
        assertEq(vault.getPosition(1).amount, 0);
    }

    function test_stopOut_runsWhilePaused() public {
        _settle(pool0, -600);
        vm.prank(owner);
        vault.pause();
        vm.prank(stranger);
        uint256 out = vault.stopOut(0);
        assertGt(out, 0);
        assertEq(vault.getPosition(0).amount, 0);
        assertTrue(vault.paused());
    }

    function test_stopOut_whilePausedStillNeedsStopLevel() public {
        _settle(pool0, -400);
        vm.prank(owner);
        vault.pause();
        vm.expectRevert(JinjjaVault.NotStopped.selector);
        vault.stopOut(0);
    }
}

contract JinjjaVaultAdminTest is VaultBase {
    function test_setAgent_movesTradingRights() public {
        address next = makeAddr("next");
        vm.expectEmit(address(vault));
        emit JinjjaVault.AgentSet(next);
        vm.prank(owner);
        vault.setAgent(next);
        vm.prank(agent);
        vm.expectRevert(JinjjaVault.NotAgent.selector);
        vault.buy(0, 1e6, 0, 0);
        vm.prank(next);
        vault.buy(0, 1e6, 0, 0);
    }

    function test_setAgent_rejectsZero() public {
        vm.prank(owner);
        vm.expectRevert(JinjjaVault.ZeroAddress.selector);
        vault.setAgent(address(0));
    }

    function test_withdraw_usdtWorksWhilePaused() public {
        vm.startPrank(owner);
        vault.pause();
        vault.withdraw(address(usdt), 400e6, owner);
        vm.stopPrank();
        assertEq(usdt.balanceOf(owner), 400e6);
    }

    function test_withdraw_assetShrinksPositionProRata() public {
        _buy(0, 100e6);
        vm.prank(owner);
        vault.withdraw(address(ast0), 50e6, owner);
        JinjjaVault.Position memory pos = vault.getPosition(0);
        assertEq(pos.amount, 49_700_000);
        assertEq(pos.costUsd, 49_849_548); // 100 * 49.7 / 99.7
        assertEq(ast0.balanceOf(owner), 50e6);
    }

    function test_withdraw_resetsDailySnapshot() public {
        JinjjaVault.Risk memory r = vault.getRisk();
        r.maxDailyLossBps = 50;
        _setRisk(r);
        _buy(0, 100e6);
        _settle(pool0, -1054);
        assertTrue(vault.breakerTripped());
        vm.prank(owner);
        vault.withdraw(address(usdt), 1, owner);
        assertFalse(vault.breakerTripped());
        assertEq(vault.day(), 0);
    }
}
