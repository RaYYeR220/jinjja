// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {TickMath} from "./TickMath.sol";

/// @title TwapMath
/// @notice Arithmetic-mean ticks from V3 tick accumulators and tick-priced quotes.
library TwapMath {
    /// @notice Mean tick of an accumulator delta over `window` seconds, rounded toward negative infinity
    /// (the Uniswap V3 OracleLibrary convention).
    function meanTick(int56 delta, uint32 window) internal pure returns (int24 tick) {
        int56 w = int56(uint56(window));
        tick = int24(delta / w);
        if (delta < 0 && delta % w != 0) tick--;
    }

    /// @notice Converts `amount` at price 1.0001^tick (token1 per token0, raw units).
    /// @param zeroForOne True: `amount` is token0, returns token1. False: `amount` is token1, returns token0.
    function quote(int24 tick, uint256 amount, bool zeroForOne) internal pure returns (uint256) {
        uint160 sqrtPriceX96 = TickMath.getSqrtPriceAtTick(tick);
        if (sqrtPriceX96 <= type(uint128).max) {
            uint256 ratioX192 = uint256(sqrtPriceX96) * sqrtPriceX96;
            return
                zeroForOne
                    ? Math.mulDiv(ratioX192, amount, 1 << 192)
                    : Math.mulDiv(1 << 192, amount, ratioX192);
        }
        uint256 ratioX128 = Math.mulDiv(sqrtPriceX96, sqrtPriceX96, 1 << 64);
        return
            zeroForOne ? Math.mulDiv(ratioX128, amount, 1 << 128) : Math.mulDiv(1 << 128, amount, ratioX128);
    }
}
