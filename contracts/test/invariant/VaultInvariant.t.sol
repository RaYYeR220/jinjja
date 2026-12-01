// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {JinjjaVault} from "../../src/JinjjaVault.sol";
import {ISwapRouter02} from "../../src/interfaces/ISwapRouter02.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {MockV3Pool} from "../mocks/MockV3Pool.sol";
import {MockSwapRouter} from "../mocks/MockSwapRouter.sol";
import {VaultHandler} from "./VaultHandler.sol";

/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 150
contract VaultInvariantTest is Test {
    JinjjaVault internal vault;
    VaultHandler internal handler;
    MockERC20 internal usdt;
    MockERC20[2] internal tokens;

    function setUp() public {
        vm.warp(1_800_000_000);
        usdt = new MockERC20("Tether USD", "USDT", 6);
        tokens[0] = new MockERC20("Asset Zero", "AST0", 6);
        tokens[1] = new MockERC20("Asset One", "AST1", 18);
        MockV3Pool p0 = new MockV3Pool(address(tokens[0]), address(usdt), 3000, 0);
        MockV3Pool p1 = new MockV3Pool(address(usdt), address(tokens[1]), 3000, 0);
        MockSwapRouter router = new MockSwapRouter();
        router.setPool(p0);
        router.setPool(p1);

        JinjjaVault.Asset[] memory assets = new JinjjaVault.Asset[](2);
        assets[0] =
            JinjjaVault.Asset({token: address(tokens[0]), pool: address(p0), fee: 3000, baseIsToken0: true});
        assets[1] =
            JinjjaVault.Asset({token: address(tokens[1]), pool: address(p1), fee: 3000, baseIsToken0: false});
        JinjjaVault.HardCaps memory caps = JinjjaVault.HardCaps({
            maxTradeUsd: 100e6,
            maxExposureBps: 6000,
            maxDailyLossBps: 500,
            minSecondsBetweenTrades: 60,
            maxSlippageBps: 100,
            stopLossBps: 500
        });
        address owner = makeAddr("owner");
        address agent = makeAddr("agent");
        vault = new JinjjaVault(
            owner, agent, IERC20(address(usdt)), ISwapRouter02(address(router)), caps, assets
        );
        usdt.mint(address(vault), 1000e6);

        handler = new VaultHandler(vault, tokens[0], tokens[1], p0, p1, owner, agent);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](9);
        selectors[0] = VaultHandler.buy.selector;
        selectors[1] = VaultHandler.buy.selector;
        selectors[2] = VaultHandler.buy.selector;
        selectors[3] = VaultHandler.sell.selector;
        selectors[4] = VaultHandler.stopOut.selector;
        selectors[5] = VaultHandler.pushSpot.selector;
        selectors[6] = VaultHandler.warp.selector;
        selectors[7] = VaultHandler.setRisk.selector;
        selectors[8] = VaultHandler.togglePause.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function invariant_buysRespectSizeCooldownAndAllowList() public view {
        assertFalse(handler.sizeBreached());
        assertFalse(handler.cooldownBreached());
        assertFalse(handler.allowBreached());
    }

    function invariant_noBuyPastDailyLossBreaker() public view {
        assertFalse(handler.breakerBreached());
    }

    function invariant_exposureWithinCapAfterEveryBuy() public view {
        assertFalse(handler.exposureBreached());
    }

    function invariant_pauseBlocksAgentTrades() public view {
        assertFalse(handler.pauseBreached());
    }

    function invariant_stopOutOnlyAtStopLevel() public view {
        assertFalse(handler.stopBreached());
    }

    function invariant_positionsBackedByBalances() public view {
        for (uint8 i; i < 2; ++i) {
            assertLe(vault.getPosition(i).amount, tokens[i].balanceOf(address(vault)));
        }
    }

    function invariant_riskWithinHardCaps() public view {
        JinjjaVault.Risk memory r = vault.getRisk();
        JinjjaVault.HardCaps memory c = vault.hardCaps();
        assertLe(r.maxTradeUsd, c.maxTradeUsd);
        assertLe(r.maxExposureBps, c.maxExposureBps);
        assertLe(r.maxDailyLossBps, c.maxDailyLossBps);
        assertGe(r.minSecondsBetweenTrades, c.minSecondsBetweenTrades);
        assertLe(r.maxSlippageBps, c.maxSlippageBps);
        assertLe(r.stopLossBps, c.stopLossBps);
    }

    function afterInvariant() external view {
        console.log("buys", handler.buys(), "sells", handler.sells());
        console.log("stops", handler.stops(), "rejected", handler.rejected());
    }
}
