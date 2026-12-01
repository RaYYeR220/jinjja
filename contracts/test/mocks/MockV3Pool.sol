// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TickMath} from "../../src/libraries/TickMath.sol";

/// @notice Uniswap V3 pool stand-in with a scriptable price path. The tick set at time t holds until the next
/// change, and `observe` integrates that path exactly the way a V3 pool's tick accumulator does.
contract MockV3Pool {
    struct Point {
        uint32 time;
        int56 cumulative;
        int24 tick;
    }

    address public immutable token0;
    address public immutable token1;
    uint24 public immutable fee;

    Point[] internal points;
    /// @notice Targets older than this revert with "OLD", like a pool whose ring buffer has been overwritten.
    uint32 public oldest;
    /// @notice When set, `observe` reverts with empty returndata (what an out-of-gas callee looks like).
    bool public revertEmpty;

    constructor(address token0_, address token1_, uint24 fee_, int24 tick_) {
        token0 = token0_;
        token1 = token1_;
        fee = fee_;
        points.push(Point(0, 0, tick_));
    }

    function setTick(int24 tick_) external {
        Point memory last = points[points.length - 1];
        uint32 nowTs = uint32(block.timestamp);
        if (last.time == nowTs) {
            points[points.length - 1].tick = tick_;
        } else {
            int56 cum = last.cumulative + int56(last.tick) * int56(uint56(nowTs - last.time));
            points.push(Point(nowTs, cum, tick_));
        }
    }

    function setOldest(uint32 oldest_) external {
        oldest = oldest_;
    }

    function setRevertEmpty(bool on) external {
        revertEmpty = on;
    }

    function currentTick() public view returns (int24) {
        return points[points.length - 1].tick;
    }

    function cumulativeAt(uint32 t) public view returns (int56) {
        require(t >= oldest, "OLD");
        uint256 i = points.length;
        while (i > 0) {
            Point memory p = points[i - 1];
            if (p.time <= t) return p.cumulative + int56(p.tick) * int56(uint56(t - p.time));
            i--;
        }
        revert("OLD");
    }

    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s)
    {
        if (revertEmpty) {
            assembly {
                revert(0, 0)
            }
        }
        tickCumulatives = new int56[](secondsAgos.length);
        secondsPerLiquidityCumulativeX128s = new uint160[](secondsAgos.length);
        for (uint256 i; i < secondsAgos.length; ++i) {
            tickCumulatives[i] = cumulativeAt(uint32(block.timestamp) - secondsAgos[i]);
        }
    }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        int24 t = currentTick();
        return (TickMath.getSqrtPriceAtTick(t), t, 0, 240, 240, 0, true);
    }
}
