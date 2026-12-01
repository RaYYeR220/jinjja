// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ISwapRouter02} from "../../src/interfaces/ISwapRouter02.sol";
import {TwapMath} from "../../src/libraries/TwapMath.sol";
import {MockERC20} from "./MockERC20.sol";
import {MockV3Pool} from "./MockV3Pool.sol";

/// @notice Swaps at the registered pool's current spot tick minus the pool fee and an optional extra haircut,
/// minting the output token. Enforces amountOutMinimum like SwapRouter02 ("Too little received").
contract MockSwapRouter is ISwapRouter02 {
    mapping(address => mapping(address => MockV3Pool)) public poolOf;
    uint256 public extraHaircutBps;

    function setPool(MockV3Pool pool) external {
        poolOf[pool.token0()][pool.token1()] = pool;
        poolOf[pool.token1()][pool.token0()] = pool;
    }

    function setExtraHaircutBps(uint256 bps) external {
        extraHaircutBps = bps;
    }

    function exactInputSingle(ExactInputSingleParams calldata p)
        external
        payable
        returns (uint256 amountOut)
    {
        MockV3Pool pool = poolOf[p.tokenIn][p.tokenOut];
        require(address(pool) != address(0), "no pool");
        require(p.fee == pool.fee(), "fee");
        IERC20(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        uint256 afterFee = p.amountIn * (1_000_000 - pool.fee()) / 1_000_000;
        amountOut = TwapMath.quote(pool.currentTick(), afterFee, p.tokenIn == pool.token0());
        amountOut = amountOut * (10_000 - extraHaircutBps) / 10_000;
        require(amountOut >= p.amountOutMinimum, "Too little received");
        MockERC20(p.tokenOut).mint(p.recipient, amountOut);
    }
}
