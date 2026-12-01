// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {TickMath} from "../src/libraries/TickMath.sol";
import {TwapMath} from "../src/libraries/TwapMath.sol";

contract TwapMathHarness {
    function sqrtAt(int24 t) external pure returns (uint160) {
        return TickMath.getSqrtPriceAtTick(t);
    }

    function meanTick(int56 delta, uint32 w) external pure returns (int24) {
        return TwapMath.meanTick(delta, w);
    }

    function quote(int24 t, uint256 amount, bool zeroForOne) external pure returns (uint256) {
        return TwapMath.quote(t, amount, zeroForOne);
    }
}

contract TwapMathTest is Test {
    TwapMathHarness h;

    function setUp() public {
        h = new TwapMathHarness();
    }

    function test_sqrtPrice_knownVectors() public view {
        assertEq(h.sqrtAt(0), 79228162514264337593543950336);
        assertEq(h.sqrtAt(1), 79232123823359799118286999568);
        assertEq(h.sqrtAt(-1), 79224201403219477170569942574);
        assertEq(h.sqrtAt(-887272), 4295128739);
        assertEq(h.sqrtAt(887272), 1461446703485210103287273052203988822378723970342);
    }

    function test_sqrtPrice_bracketsMainnetWhskSlot0() public view {
        // HSKSwap WHSK/USDT slot0 read on Dec 1 2026: tick -301538, sqrtPriceX96 22459488201086925462196.
        uint160 spot = 22459488201086925462196;
        assertLe(h.sqrtAt(-301538), spot);
        assertGt(h.sqrtAt(-301537), spot);
    }

    function test_sqrtPrice_revertsOutsideRange() public {
        vm.expectRevert();
        h.sqrtAt(887273);
        vm.expectRevert();
        h.sqrtAt(-887273);
    }

    function test_meanTick_roundsTowardNegativeInfinity() public view {
        assertEq(h.meanTick(7, 2), 3);
        assertEq(h.meanTick(-7, 2), -4);
        assertEq(h.meanTick(-6, 2), -3);
        assertEq(h.meanTick(0, 300), 0);
        assertEq(h.meanTick(-300, 300), -1);
        assertEq(h.meanTick(-301, 300), -2);
    }

    function test_quote_tickZeroIsOneToOne() public view {
        assertEq(h.quote(0, 1_000_000, true), 1_000_000);
        assertEq(h.quote(0, 1_000_000, false), 1_000_000);
    }

    function test_quote_tick6932IsAboutTwo() public view {
        // 1.0001^6932 = 2.0000363238...
        assertApproxEqAbs(h.quote(6932, 1e18, true), 2.0000363238e18, 1e9);
        assertApproxEqAbs(h.quote(6932, 2e18, false), 0.9999818384e18, 1e9);
    }

    function test_quote_mainnetPrices() public view {
        // 1 WHSK (18 dec) at tick -301538 = 0.0803573 USDT (6 dec).
        assertApproxEqAbs(h.quote(-301538, 1e18, true), 80357, 1);
        // 1 USDT buys 12.444 WHSK.
        assertApproxEqRel(h.quote(-301538, 1e6, false), 12.4444e18, 1e14);
        // 1 WBTC (8 dec) at tick 64048 = 60454.72 USDT.
        assertApproxEqAbs(h.quote(64048, 1e8, true), 60454722012, 1000);
    }
}
