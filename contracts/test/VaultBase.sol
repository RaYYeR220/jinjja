// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {JinjjaVault} from "../src/JinjjaVault.sol";
import {ISwapRouter02} from "../src/interfaces/ISwapRouter02.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockV3Pool} from "./mocks/MockV3Pool.sol";
import {MockSwapRouter} from "./mocks/MockSwapRouter.sol";

/// Two assets priced 1:1 in raw units at tick 0. Asset 0 is token0 of its pool, asset 1 is token1 of its pool.
/// The mock router fills at the pool's spot tick minus the 0.3% pool fee.
abstract contract VaultBase is Test {
    uint256 internal constant T0 = 1_800_000_000;

    MockERC20 internal usdt;
    MockERC20 internal ast0;
    MockERC20 internal ast1;
    MockV3Pool internal pool0;
    MockV3Pool internal pool1;
    MockSwapRouter internal router;
    JinjjaVault internal vault;

    address internal owner = makeAddr("owner");
    address internal agent = makeAddr("agent");
    address internal stranger = makeAddr("stranger");

    function setUp() public virtual {
        vm.warp(T0);
        usdt = new MockERC20("Tether USD", "USDT", 6);
        ast0 = new MockERC20("Asset Zero", "AST0", 6);
        ast1 = new MockERC20("Asset One", "AST1", 18);
        pool0 = new MockV3Pool(address(ast0), address(usdt), 3000, 0);
        pool1 = new MockV3Pool(address(usdt), address(ast1), 3000, 0);
        router = new MockSwapRouter();
        router.setPool(pool0);
        router.setPool(pool1);
        vault = new JinjjaVault(
            owner, agent, IERC20(address(usdt)), ISwapRouter02(address(router)), _caps(), _assets()
        );
        usdt.mint(address(vault), 1000e6);
    }

    function _caps() internal pure returns (JinjjaVault.HardCaps memory) {
        return JinjjaVault.HardCaps({
            maxTradeUsd: 100e6,
            maxExposureBps: 5000,
            maxDailyLossBps: 1000,
            minSecondsBetweenTrades: 60,
            maxSlippageBps: 100,
            stopLossBps: 500
        });
    }

    function _assets() internal view returns (JinjjaVault.Asset[] memory a) {
        a = new JinjjaVault.Asset[](2);
        a[0] = JinjjaVault.Asset({token: address(ast0), pool: address(pool0), fee: 3000, baseIsToken0: true});
        a[1] = JinjjaVault.Asset({token: address(ast1), pool: address(pool1), fee: 3000, baseIsToken0: false});
    }

    /// @dev Sets the pool tick now and lets it age a full TWAP window so the TWAP equals it.
    function _settle(MockV3Pool p, int24 tick) internal {
        p.setTick(tick);
        vm.warp(vm.getBlockTimestamp() + 300);
    }

    function _buy(uint8 assetId, uint256 usdtIn) internal returns (uint256) {
        vm.prank(agent);
        return vault.buy(assetId, usdtIn, 0, 7);
    }

    function _sell(uint8 assetId, uint256 amountIn) internal returns (uint256) {
        vm.prank(agent);
        return vault.sell(assetId, amountIn, 0, 7);
    }

    function _setRisk(JinjjaVault.Risk memory r) internal {
        vm.prank(owner);
        vault.setRisk(r);
    }
}
