// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IUniswapV3PoolLike} from "./interfaces/IUniswapV3PoolLike.sol";
import {ISwapRouter02} from "./interfaces/ISwapRouter02.sol";
import {TwapMath} from "./libraries/TwapMath.sol";

/// @title JinjjaVault
/// @notice A USDT vault in which a trading agent may swap into and out of a fixed set of assets on a Uniswap V3
/// (HSKSwap) router, only within limits set by the owner. Every limit the owner sets is bounded by hard caps
/// fixed at deployment. Every swap's minimum output is floored on-chain from the pool's own 5-minute TWAP, so a
/// spot price pushed away from the TWAP (a sandwich) makes the swap revert instead of filling badly.
/// @dev Ticks stored and emitted by this contract are oriented as the asset's price in USDT (raw units):
/// price = 1.0001^tick. Positions, NAV and exposure are valued at the TWAP, never at spot.
contract JinjjaVault is Ownable2Step, Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ types

    struct Asset {
        address token;
        address pool;
        uint24 fee;
        bool baseIsToken0;
    }

    /// @notice Immutable bounds for `Risk`. `minSecondsBetweenTrades` is a floor; every other field is a ceiling.
    struct HardCaps {
        uint96 maxTradeUsd;
        uint16 maxExposureBps;
        uint16 maxDailyLossBps;
        uint32 minSecondsBetweenTrades;
        uint16 maxSlippageBps;
        uint16 stopLossBps;
    }

    struct Risk {
        uint96 maxTradeUsd;
        uint16 maxExposureBps;
        uint16 maxDailyLossBps;
        uint32 minSecondsBetweenTrades;
        uint16 maxSlippageBps;
        uint16 stopLossBps;
        uint8 allowedAssets;
    }

    struct Position {
        uint128 amount;
        uint96 costUsd;
        int24 entryTick;
    }

    // ------------------------------------------------------------------ constants

    uint32 public constant TWAP_WINDOW = 300;
    uint256 public constant MAX_ASSETS = 8;
    uint16 public constant MAX_SLIPPAGE_CAP_BPS = 1000;
    uint256 internal constant BPS = 10_000;

    // ------------------------------------------------------------------ storage

    IERC20 public immutable usdt;
    ISwapRouter02 public immutable router;

    uint96 internal immutable capMaxTradeUsd;
    uint16 internal immutable capMaxExposureBps;
    uint16 internal immutable capMaxDailyLossBps;
    uint32 internal immutable capMinSecondsBetweenTrades;
    uint16 internal immutable capMaxSlippageBps;
    uint16 internal immutable capStopLossBps;

    /// @notice Key allowed to call `buy` and `sell`.
    address public agent;
    /// @notice Timestamp of the last buy, sell or stop-out.
    uint64 public lastTradeAt;
    /// @notice UTC day (timestamp / 1 days) of the current NAV snapshot; 0 when no snapshot is held.
    uint64 public day;
    /// @notice NAV at the first trade of `day`.
    uint256 public dayStartNav;

    Risk internal _risk;
    Asset[] internal _assets;
    mapping(uint256 assetId => Position) internal _positions;

    // ------------------------------------------------------------------ events

    event Trade(
        uint8 indexed assetId,
        bool isBuy,
        uint256 amountIn,
        uint256 amountOut,
        int24 twapTick,
        uint256 indexed signalId
    );
    event StopOut(uint8 indexed assetId, address indexed caller, uint256 amountIn, uint256 amountOut);
    event RiskSet(Risk risk);
    event AgentSet(address agent);
    event Withdrawn(address indexed token, uint256 amount, address indexed to);
    event DayStarted(uint64 day, uint256 nav);

    // ------------------------------------------------------------------ errors

    error ZeroAddress();
    error InvalidAssetCount();
    error InvalidAsset(uint256 index);
    error InvalidCaps();
    error InvalidRisk();
    error NotAgent();
    error UnknownAsset();
    error AssetNotAllowed();
    error ZeroAmount();
    error TradeTooLarge();
    error Cooldown();
    error DailyLossLimit();
    error ExposureTooHigh();
    error InsufficientPosition();
    error NoPosition();
    error NotStopped();

    // ------------------------------------------------------------------ construction

    /// @param owner_ Vault owner: sets risk, pauses, withdraws.
    /// @param agent_ Trading key.
    /// @param usdt_ Quote and accounting token.
    /// @param router_ SwapRouter02 used for every swap.
    /// @param caps Immutable bounds for the risk parameters; also the initial risk parameters.
    /// @param assets Tradable assets (1 to 8); the array index is the asset id. Each pool must pair the asset
    /// with USDT at the given fee and orientation.
    constructor(
        address owner_,
        address agent_,
        IERC20 usdt_,
        ISwapRouter02 router_,
        HardCaps memory caps,
        Asset[] memory assets
    ) Ownable(owner_) {
        if (agent_ == address(0) || address(usdt_) == address(0) || address(router_) == address(0)) {
            revert ZeroAddress();
        }
        if (
            caps.maxTradeUsd == 0 || caps.maxExposureBps > BPS || caps.maxDailyLossBps > BPS
                || caps.maxSlippageBps > MAX_SLIPPAGE_CAP_BPS || caps.stopLossBps == 0
                || caps.stopLossBps >= BPS
        ) revert InvalidCaps();
        if (assets.length == 0 || assets.length > MAX_ASSETS) revert InvalidAssetCount();

        for (uint256 i; i < assets.length; ++i) {
            Asset memory a = assets[i];
            if (a.token == address(0) || a.token == address(usdt_)) revert InvalidAsset(i);
            for (uint256 j; j < i; ++j) {
                if (assets[j].token == a.token) revert InvalidAsset(i);
            }
            IUniswapV3PoolLike pool = IUniswapV3PoolLike(a.pool);
            (address base, address quote) =
                a.baseIsToken0 ? (pool.token0(), pool.token1()) : (pool.token1(), pool.token0());
            if (base != a.token || quote != address(usdt_) || pool.fee() != a.fee) revert InvalidAsset(i);
            _assets.push(a);
        }

        usdt = usdt_;
        router = router_;
        agent = agent_;
        capMaxTradeUsd = caps.maxTradeUsd;
        capMaxExposureBps = caps.maxExposureBps;
        capMaxDailyLossBps = caps.maxDailyLossBps;
        capMinSecondsBetweenTrades = caps.minSecondsBetweenTrades;
        capMaxSlippageBps = caps.maxSlippageBps;
        capStopLossBps = caps.stopLossBps;
        _risk = Risk({
            maxTradeUsd: caps.maxTradeUsd,
            maxExposureBps: caps.maxExposureBps,
            maxDailyLossBps: caps.maxDailyLossBps,
            minSecondsBetweenTrades: caps.minSecondsBetweenTrades,
            maxSlippageBps: caps.maxSlippageBps,
            stopLossBps: caps.stopLossBps,
            allowedAssets: uint8((1 << assets.length) - 1)
        });
        emit AgentSet(agent_);
        emit RiskSet(_risk);
    }

    modifier onlyAgent() {
        if (msg.sender != agent) revert NotAgent();
        _;
    }

    // ------------------------------------------------------------------ trading

    /// @notice Swaps `usdtIn` USDT into asset `assetId`. Agent only.
    /// @dev Checks: asset allowed, size, cooldown, daily loss breaker, then swaps with
    /// amountOutMinimum = max(minOut, TWAP quote * (1 - maxSlippage)), then checks exposure after the trade.
    /// @param minOut The agent's own minimum output; the TWAP floor applies when it is higher.
    /// @param signalId Signal the trade acts on (0 if none), echoed in the Trade event.
    /// @return amountOut Asset received.
    function buy(uint8 assetId, uint256 usdtIn, uint256 minOut, uint256 signalId)
        external
        onlyAgent
        whenNotPaused
        nonReentrant
        returns (uint256 amountOut)
    {
        Asset memory a = _asset(assetId);
        Risk memory r = _risk;
        if (r.allowedAssets & (1 << assetId) == 0) revert AssetNotAllowed();
        if (usdtIn == 0) revert ZeroAmount();
        if (usdtIn > r.maxTradeUsd) revert TradeTooLarge();
        if (block.timestamp < uint256(lastTradeAt) + r.minSecondsBetweenTrades) revert Cooldown();

        (uint256 exposureBefore, int24 tick) = _exposureAndTick(assetId);
        uint256 navBefore = usdt.balanceOf(address(this)) + exposureBefore;
        _rollDay(navBefore);
        if (navBefore * BPS < dayStartNav * (BPS - r.maxDailyLossBps)) revert DailyLossLimit();

        uint256 floor =
            TwapMath.quote(_raw(tick, a), usdtIn, !a.baseIsToken0) * (BPS - r.maxSlippageBps) / BPS;
        amountOut = _swap(address(usdt), a.token, a.fee, usdtIn, Math.max(minOut, floor));
        if (amountOut == 0) revert ZeroAmount();

        Position storage p = _positions[assetId];
        uint256 held = p.amount;
        uint256 total = held + amountOut;
        p.entryTick = int24((int256(held) * p.entryTick + int256(amountOut) * tick) / int256(total));
        p.amount = SafeCast.toUint128(total);
        p.costUsd = SafeCast.toUint96(uint256(p.costUsd) + usdtIn);
        lastTradeAt = uint64(block.timestamp);

        uint256 exposureAfter = exposureBefore + _valueAt(a, tick, amountOut);
        uint256 navAfter = usdt.balanceOf(address(this)) + exposureAfter;
        if (exposureAfter * BPS > navAfter * r.maxExposureBps) revert ExposureTooHigh();

        emit Trade(assetId, true, usdtIn, amountOut, tick, signalId);
    }

    /// @notice Swaps `amountIn` of asset `assetId` back into USDT. Agent only. Not size or cooldown limited, and
    /// allowed when the asset is no longer allowed or the daily breaker has tripped.
    /// @param minOut The agent's own minimum USDT output; the TWAP floor applies when it is higher.
    /// @param signalId Signal the trade acts on (0 if none), echoed in the Trade event.
    /// @return amountOut USDT received.
    function sell(uint8 assetId, uint256 amountIn, uint256 minOut, uint256 signalId)
        external
        onlyAgent
        whenNotPaused
        nonReentrant
        returns (uint256 amountOut)
    {
        _asset(assetId);
        if (amountIn == 0) revert ZeroAmount();
        if (amountIn > _positions[assetId].amount) revert InsufficientPosition();
        _rollDayIfNew();
        int24 tick = twapTick(assetId);
        amountOut = _sellAt(assetId, amountIn, minOut, tick);
        emit Trade(assetId, false, amountIn, amountOut, tick, signalId);
    }

    /// @notice Sells the whole position in `assetId` once its TWAP price is at or below
    /// entry price * (1 - stopLossBps). Callable by anyone, also while paused: pausing stops the agent's
    /// discretionary trades, while a stop-out only reduces risk. The TWAP floor still applies.
    /// @return amountOut USDT received.
    function stopOut(uint8 assetId) external nonReentrant returns (uint256 amountOut) {
        _asset(assetId);
        Position storage p = _positions[assetId];
        uint256 amountIn = p.amount;
        if (amountIn == 0) revert NoPosition();
        int24 tick = twapTick(assetId);
        uint256 priceNow = TwapMath.quote(tick, 1 << 128, true);
        uint256 stopPrice =
            Math.mulDiv(TwapMath.quote(p.entryTick, 1 << 128, true), BPS - _risk.stopLossBps, BPS);
        if (priceNow > stopPrice) revert NotStopped();
        _rollDayIfNew();
        amountOut = _sellAt(assetId, amountIn, 0, tick);
        emit StopOut(assetId, msg.sender, amountIn, amountOut);
        emit Trade(assetId, false, amountIn, amountOut, tick, 0);
    }

    // ------------------------------------------------------------------ owner

    /// @notice Sets the risk parameters; each must be within the hard caps. Owner only.
    function setRisk(Risk calldata r) external onlyOwner {
        if (
            r.maxTradeUsd > capMaxTradeUsd || r.maxExposureBps > capMaxExposureBps
                || r.maxDailyLossBps > capMaxDailyLossBps
                || r.minSecondsBetweenTrades < capMinSecondsBetweenTrades
                || r.maxSlippageBps > capMaxSlippageBps || r.stopLossBps == 0
                || r.stopLossBps > capStopLossBps || uint256(r.allowedAssets) >> _assets.length != 0
        ) revert InvalidRisk();
        _risk = r;
        emit RiskSet(r);
    }

    /// @notice Replaces the trading key. Owner only.
    function setAgent(address agent_) external onlyOwner {
        if (agent_ == address(0)) revert ZeroAddress();
        agent = agent_;
        emit AgentSet(agent_);
    }

    /// @notice Kill switch for the agent: blocks `buy` and `sell`. `stopOut` and `withdraw` keep working. Owner only.
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Lifts the kill switch. Owner only.
    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Sends `amount` of `token` to `to`. Owner only; works while paused. A tracked position shrinks to
    /// the remaining balance (cost basis pro rata), and the daily NAV snapshot is cleared so the next trade
    /// re-snapshots instead of reading the withdrawal as a loss.
    function withdraw(address token, uint256 amount, address to) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        IERC20(token).safeTransfer(to, amount);
        uint256 n = _assets.length;
        for (uint256 i; i < n; ++i) {
            if (_assets[i].token != token) continue;
            Position storage p = _positions[i];
            uint256 bal = IERC20(token).balanceOf(address(this));
            if (bal < p.amount) {
                p.costUsd = uint96(uint256(p.costUsd) * bal / p.amount);
                p.amount = uint128(bal);
                if (bal == 0) p.entryTick = 0;
            }
            break;
        }
        day = 0;
        dayStartNav = 0;
        emit Withdrawn(token, amount, to);
    }

    // ------------------------------------------------------------------ views

    /// @notice Current risk parameters.
    function getRisk() external view returns (Risk memory) {
        return _risk;
    }

    /// @notice Immutable hard caps.
    function hardCaps() external view returns (HardCaps memory) {
        return HardCaps({
            maxTradeUsd: capMaxTradeUsd,
            maxExposureBps: capMaxExposureBps,
            maxDailyLossBps: capMaxDailyLossBps,
            minSecondsBetweenTrades: capMinSecondsBetweenTrades,
            maxSlippageBps: capMaxSlippageBps,
            stopLossBps: capStopLossBps
        });
    }

    /// @notice Number of configured assets.
    function assetCount() external view returns (uint256) {
        return _assets.length;
    }

    /// @notice Asset `assetId`.
    function getAsset(uint8 assetId) external view returns (Asset memory) {
        return _asset(assetId);
    }

    /// @notice Tracked position in asset `assetId`.
    function getPosition(uint8 assetId) external view returns (Position memory) {
        return _positions[assetId];
    }

    /// @notice 5-minute TWAP tick of the asset's pool, oriented as the asset's price in USDT.
    function twapTick(uint8 assetId) public view returns (int24) {
        Asset memory a = _asset(assetId);
        uint32[] memory ago = new uint32[](2);
        ago[0] = TWAP_WINDOW;
        (int56[] memory cum,) = IUniswapV3PoolLike(a.pool).observe(ago);
        int24 t = TwapMath.meanTick(cum[1] - cum[0], TWAP_WINDOW);
        return a.baseIsToken0 ? t : -t;
    }

    /// @notice USDT value of all tracked positions at TWAP.
    function exposure() public view returns (uint256 total) {
        (total,) = _exposureAndTick(type(uint8).max);
    }

    /// @notice USDT balance plus tracked positions at TWAP.
    function nav() public view returns (uint256) {
        return usdt.balanceOf(address(this)) + exposure();
    }

    /// @notice True when today's NAV is below the day-start snapshot by more than maxDailyLossBps (buys blocked).
    function breakerTripped() external view returns (bool) {
        if (day != block.timestamp / 1 days) return false;
        return nav() * BPS < dayStartNav * (BPS - _risk.maxDailyLossBps);
    }

    // ------------------------------------------------------------------ internals

    function _asset(uint8 assetId) internal view returns (Asset memory) {
        if (assetId >= _assets.length) revert UnknownAsset();
        return _assets[assetId];
    }

    /// @dev Raw pool tick from an oriented tick.
    function _raw(int24 tick, Asset memory a) internal pure returns (int24) {
        return a.baseIsToken0 ? tick : -tick;
    }

    /// @dev USDT value of `amount` of asset `a` at oriented tick `tick`.
    function _valueAt(Asset memory a, int24 tick, uint256 amount) internal pure returns (uint256) {
        return TwapMath.quote(_raw(tick, a), amount, a.baseIsToken0);
    }

    /// @dev Values every held position at TWAP and returns the TWAP tick of `target` (computed even when the
    /// target holds nothing). One observe() per asset involved.
    function _exposureAndTick(uint8 target) internal view returns (uint256 total, int24 targetTick) {
        uint256 n = _assets.length;
        for (uint256 i; i < n; ++i) {
            uint256 amount = _positions[i].amount;
            if (amount == 0 && i != target) continue;
            int24 t = twapTick(uint8(i));
            if (i == target) targetTick = t;
            if (amount != 0) total += _valueAt(_assets[i], t, amount);
        }
    }

    function _rollDay(uint256 currentNav) internal {
        uint64 today = uint64(block.timestamp / 1 days);
        if (today != day) {
            day = today;
            dayStartNav = currentNav;
            emit DayStarted(today, currentNav);
        }
    }

    function _rollDayIfNew() internal {
        if (block.timestamp / 1 days != day) _rollDay(nav());
    }

    function _sellAt(uint8 assetId, uint256 amountIn, uint256 minOut, int24 tick)
        internal
        returns (uint256 amountOut)
    {
        Asset memory a = _assets[assetId];
        uint256 floor = _valueAt(a, tick, amountIn) * (BPS - _risk.maxSlippageBps) / BPS;
        amountOut = _swap(a.token, address(usdt), a.fee, amountIn, Math.max(minOut, floor));

        Position storage p = _positions[assetId];
        uint256 held = p.amount;
        if (amountIn == held) {
            delete _positions[assetId];
        } else {
            p.costUsd = uint96(uint256(p.costUsd) - uint256(p.costUsd) * amountIn / held);
            p.amount = uint128(held - amountIn);
        }
        lastTradeAt = uint64(block.timestamp);
    }

    function _swap(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn, uint256 amountOutMinimum)
        internal
        returns (uint256)
    {
        IERC20(tokenIn).forceApprove(address(router), amountIn);
        return router.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                fee: fee,
                recipient: address(this),
                amountIn: amountIn,
                amountOutMinimum: amountOutMinimum,
                sqrtPriceLimitX96: 0
            })
        );
    }
}
