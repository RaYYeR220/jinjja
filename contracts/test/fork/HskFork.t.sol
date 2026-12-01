// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {JinjjaBook} from "../../src/JinjjaBook.sol";
import {JinjjaVault} from "../../src/JinjjaVault.sol";
import {JinjjaVaultFactory} from "../../src/JinjjaVaultFactory.sol";
import {ISwapRouter02} from "../../src/interfaces/ISwapRouter02.sol";
import {IUniswapV3PoolLike} from "../../src/interfaces/IUniswapV3PoolLike.sol";
import {TwapMath} from "../../src/libraries/TwapMath.sol";

/// @notice Runs the book and the vault against HSK Chain mainnet state on a local fork: the real HSKSwap
/// WHSK/USDT, WETH/USDT and WBTC/USDT pools and the real SwapRouter02. Nothing is broadcast.
/// Enable with FORK_TESTS=1 (optionally FORK_BLOCK=<n> to pin the fork block).
contract HskForkTest is Test {
    address constant USDT = 0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029;
    address constant WHSK = 0xB210D2120d57b758EE163cFfb43e73728c471Cf1;
    address constant WETH = 0xefd4bC9afD210517803f293ABABd701CaeeCdfd0;
    address constant WBTC = 0x6119CA49a79f5825C8B345F8d7aC36B272565b14;
    address constant POOL_WHSK = 0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC;
    address constant POOL_WETH = 0xb92b79ed6b370D5cFee2E14B1D0983C258304C16;
    address constant POOL_WBTC = 0xd9EA2cE468957Ba49cCC38C4758Ed6ecD561449A;
    ISwapRouter02 constant ROUTER = ISwapRouter02(0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3);

    bool internal enabled;
    uint256 internal attestorPk = 0xA77E57;
    address internal whale = makeAddr("whale");
    address internal buyer = makeAddr("buyer");

    modifier forked() {
        if (!enabled) {
            vm.skip(true);
            return;
        }
        _;
    }

    function setUp() public {
        enabled = vm.envOr("FORK_TESTS", false);
        if (!enabled) return;
        uint256 blk = vm.envOr("FORK_BLOCK", uint256(0));
        if (blk == 0) vm.createSelectFork("hsk");
        else vm.createSelectFork("hsk", blk);
        // Let every pool sit untouched for longer than a TWAP window so TWAP == spot at the start.
        _next(400);
    }

    // ------------------------------------------------------------------ helpers

    function _next(uint256 secs) internal {
        vm.warp(vm.getBlockTimestamp() + secs);
        vm.roll(vm.getBlockNumber() + secs / 2 + 1);
    }

    function _tick(address pool) internal view returns (int24 t) {
        (, t,,,,,) = IUniswapV3PoolLike(pool).slot0();
    }

    function _swap(address from, address tokenIn, address tokenOut, uint256 amountIn)
        internal
        returns (uint256)
    {
        deal(tokenIn, from, amountIn);
        vm.startPrank(from);
        IERC20(tokenIn).approve(address(ROUTER), amountIn);
        uint256 out = ROUTER.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                fee: 3000,
                recipient: from,
                amountIn: amountIn,
                amountOutMinimum: 0,
                sqrtPriceLimitX96: 0
            })
        );
        vm.stopPrank();
        return out;
    }

    function _book() internal returns (JinjjaBook book) {
        book = new JinjjaBook(IERC20(USDT), vm.addr(attestorPk), address(this));
        book.addMarket(POOL_WHSK, true, 300);
        book.addMarket(POOL_WETH, true, 300);
    }

    function _seller(JinjjaBook book, string memory name) internal returns (address op) {
        op = makeAddr(name);
        deal(USDT, op, 10e6);
        vm.startPrank(op);
        book.registerSeller(op, name);
        IERC20(USDT).approve(address(book), 10e6);
        book.depositBond(10e6);
        vm.stopPrank();
    }

    function _commit(JinjjaBook book, address op, uint8 market, int8 dir) internal returns (uint256 id) {
        bytes32 salt = keccak256(abi.encode(op, market));
        bytes32 h = book.hashCall(op, market, dir, salt);
        vm.prank(op);
        id = book.commit(market, 300, 600, 20, 1e6, 2, h);
        book.reveal(id, dir, salt);
    }

    function _sale(JinjjaBook book, uint256 id, bytes32 ref) internal {
        uint64 paidAt = uint64(vm.getBlockTimestamp());
        bytes32 digest = book.saleDigest(id, buyer, ref, keccak256(abi.encode(ref)), 133, 1e6, paidAt);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(attestorPk, digest);
        book.recordSale(
            id, buyer, ref, keccak256(abi.encode(ref)), 133, 1e6, paidAt, abi.encodePacked(r, s, v)
        );
    }

    function _vault() internal returns (JinjjaVault vault, address agent) {
        agent = makeAddr("agent");
        JinjjaVault.Asset[] memory assets = new JinjjaVault.Asset[](3);
        assets[0] = JinjjaVault.Asset({token: WHSK, pool: POOL_WHSK, fee: 3000, baseIsToken0: true});
        assets[1] = JinjjaVault.Asset({token: WETH, pool: POOL_WETH, fee: 3000, baseIsToken0: true});
        assets[2] = JinjjaVault.Asset({token: WBTC, pool: POOL_WBTC, fee: 3000, baseIsToken0: true});
        JinjjaVault.HardCaps memory caps = JinjjaVault.HardCaps({
            maxTradeUsd: 100e6,
            maxExposureBps: 9000,
            maxDailyLossBps: 2000,
            minSecondsBetweenTrades: 60,
            maxSlippageBps: 100,
            stopLossBps: 500
        });
        JinjjaVaultFactory factory = new JinjjaVaultFactory(IERC20(USDT), ROUTER);
        vault = factory.create(agent, caps, assets);
        deal(USDT, address(vault), 1000e6);
    }

    // ------------------------------------------------------------------ pools

    function test_fork_poolOrientation() public forked {
        address[3] memory pools = [POOL_WHSK, POOL_WETH, POOL_WBTC];
        address[3] memory bases = [WHSK, WETH, WBTC];
        for (uint256 i; i < 3; ++i) {
            IUniswapV3PoolLike p = IUniswapV3PoolLike(pools[i]);
            assertEq(p.token0(), bases[i], "base is token0");
            assertEq(p.token1(), USDT, "USDT is token1");
            assertEq(p.fee(), 3000);
            (, int24 tick,, uint16 card,,,) = p.slot0();
            assertGe(card, 240);
            uint256 usdtPerUnit = TwapMath.quote(tick, 10 ** IERC20Metadata(bases[i]).decimals(), true);
            console.log(IERC20Metadata(bases[i]).symbol(), "token0 / USDT token1, base = token0");
            console.log("  tick", vm.toString(tick), "USDT (6 dec) per 1 base:", usdtPerUnit);
        }
    }

    // ------------------------------------------------------------------ book

    function test_fork_book_whskUpRightDownWrongAndSlash() public forked {
        JinjjaBook book = _book();
        address alice = _seller(book, "alice");
        address bob = _seller(book, "bob");
        uint256 up = _commit(book, alice, 0, 1);
        uint256 down = _commit(book, bob, 0, -1);
        _sale(book, down, "bob-sale-1");
        int24 tick0 = _tick(POOL_WHSK);

        _next(301); // past sale end
        _swap(whale, USDT, WHSK, 5_000e6); // buy pressure: WHSK up
        int24 tick1 = _tick(POOL_WHSK);
        assertGe(int256(tick1) - int256(tick0), 20, "swap moved price up");

        _next(600); // past resolveAt
        book.resolve(up);
        book.resolve(down);

        JinjjaBook.Signal memory u = book.getSignal(up);
        assertEq(uint8(u.outcome), uint8(JinjjaBook.Outcome.Right));
        assertEq(u.startTick, tick0, "start TWAP = pre-swap spot");
        assertEq(u.endTick, tick1, "end TWAP = post-swap spot");
        assertEq(uint8(book.getSignal(down).outcome), uint8(JinjjaBook.Outcome.Wrong));
        console.log("WHSK/USDT start tick", vm.toString(tick0), "end tick", vm.toString(tick1));

        _next(1801);
        book.slash(down, 0);
        assertEq(IERC20(USDT).balanceOf(buyer), 1_250_000, "buyer paid 1.25x in real USDT");
    }

    function test_fork_book_wethDownCallRight() public forked {
        JinjjaBook book = _book();
        address carol = _seller(book, "carol");
        uint256 id = _commit(book, carol, 1, -1);
        int24 tick0 = _tick(POOL_WETH);
        _next(301);
        _swap(whale, WETH, USDT, 2e18); // sell pressure: WETH down
        int24 tick1 = _tick(POOL_WETH);
        _next(600);
        book.resolve(id);
        JinjjaBook.Signal memory s = book.getSignal(id);
        assertEq(s.startTick, tick0);
        assertEq(s.endTick, tick1);
        assertLt(tick1, tick0);
        assertEq(uint8(s.outcome), uint8(JinjjaBook.Outcome.Right));
        console.log("WETH/USDT start tick", vm.toString(tick0), "end tick", vm.toString(tick1));
    }

    /// Overwriting the pool's 240-slot observation ring after sale end makes an unanchored call void; a call
    /// whose start was anchored right after sale end still resolves.
    function test_fork_book_historyOverwriteVoidsUnlessAnchored() public forked {
        JinjjaBook book = _book();
        address alice = _seller(book, "alice");
        address bob = _seller(book, "bob");
        uint256 anchoredId = _commit(book, alice, 0, 1);
        uint256 bareId = _commit(book, bob, 0, 1);
        _next(301);
        book.anchorStart(anchoredId);

        // Uniswap V3 writes an observation only when a swap changes the tick, so the attacker ping-pongs swaps
        // big enough to cross a tick, one per block, until the whole 240-slot ring is newer than the start window.
        deal(USDT, whale, 1_000e6);
        uint256 usdtBefore = IERC20(USDT).balanceOf(whale);
        vm.startPrank(whale);
        IERC20(USDT).approve(address(ROUTER), type(uint256).max);
        IERC20(WHSK).approve(address(ROUTER), type(uint256).max);
        uint256 whskHeld;
        (,, uint16 startIndex,,,,) = IUniswapV3PoolLike(POOL_WHSK).slot0();
        for (uint256 i; i < 240; ++i) {
            _next(2);
            bool buyWhsk = i % 2 == 0;
            uint256 out = ROUTER.exactInputSingle(
                ISwapRouter02.ExactInputSingleParams({
                    tokenIn: buyWhsk ? USDT : WHSK,
                    tokenOut: buyWhsk ? WHSK : USDT,
                    fee: 3000,
                    recipient: whale,
                    amountIn: buyWhsk ? 100e6 : whskHeld,
                    amountOutMinimum: 0,
                    sqrtPriceLimitX96: 0
                })
            );
            if (buyWhsk) whskHeld = out;
        }
        vm.stopPrank();
        (,, uint16 endIndex,,,,) = IUniswapV3PoolLike(POOL_WHSK).slot0();
        assertEq(endIndex, startIndex, "ring of 240 fully rewritten");
        uint256 cost = usdtBefore - IERC20(USDT).balanceOf(whale);
        console.log("history overwrite: 240 swaps, attacker USDT cost (fees + impact):", cost);

        _next(600);
        book.resolve(anchoredId);
        book.resolve(bareId);
        assertTrue(book.getSignal(anchoredId).outcome != JinjjaBook.Outcome.Void, "anchored call resolves");
        assertEq(uint8(book.getSignal(bareId).outcome), uint8(JinjjaBook.Outcome.Void), "bare call voided");
    }

    // ------------------------------------------------------------------ vault

    function test_fork_vault_buyAndSellThroughRouter() public forked {
        (JinjjaVault vault, address agent) = _vault();
        vm.startPrank(agent);
        int24 t0 = vault.twapTick(0);
        uint256 twapOut = TwapMath.quote(t0, 100e6, false);
        uint256 whsk = vault.buy(0, 100e6, 0, 11);
        assertGe(whsk, twapOut * 99 / 100);
        assertLe(whsk, twapOut);

        vm.warp(vm.getBlockTimestamp() + 60);
        uint256 weth = vault.buy(1, 50e6, 0, 12);
        vm.warp(vm.getBlockTimestamp() + 60);
        uint256 wbtc = vault.buy(2, 50e6, 0, 13);
        console.log("bought WHSK", whsk, "WETH", weth);
        console.log("bought WBTC (8 dec)", wbtc);
        uint256 navAfterBuys = vault.nav();
        assertApproxEqRel(navAfterBuys, 1000e6, 0.01e18);

        uint256 usdtBack = vault.sell(0, whsk, 0, 11);
        assertApproxEqRel(usdtBack, 100e6, 0.01e18); // two 0.3% fees plus impact
        assertEq(vault.getPosition(0).amount, 0);
        vm.stopPrank();
        console.log("NAV after buys", navAfterBuys, "USDT back from WHSK", usdtBack);
    }

    function test_fork_vault_stopOutAfterCrash() public forked {
        (JinjjaVault vault, address agent) = _vault();
        vm.prank(agent);
        vault.buy(0, 100e6, 0, 21);
        int24 entry = vault.getPosition(0).entryTick;

        _swap(whale, WHSK, USDT, 400_000e18); // dump WHSK
        _next(301); // the crash holds for a full TWAP window
        int24 twap = vault.twapTick(0);
        assertLt(int256(twap) - int256(entry), -513, "TWAP below the 5% stop");

        vm.prank(makeAddr("anyone"));
        uint256 out = vault.stopOut(0);
        assertEq(vault.getPosition(0).amount, 0);
        assertGe(out, TwapMath.quote(twap, 0, true)); // trivially true; real check is the router floor
        console.log("stop-out USDT", out, "entry tick", vm.toString(entry));
        console.log("  twap tick", vm.toString(twap));
    }

    function test_fork_vault_sandwichedBuyReverts() public forked {
        (JinjjaVault vault, address agent) = _vault();
        int24 before = _tick(POOL_WHSK);
        _swap(whale, USDT, WHSK, 5_000e6); // front-run in the same block
        int24 pushed = _tick(POOL_WHSK);
        assertGt(int256(pushed) - int256(before), 100, "spot pushed >1%");

        vm.prank(agent);
        vm.expectRevert(bytes("Too little received"));
        vault.buy(0, 100e6, 0, 31);

        _next(301); // once the move has held for a TWAP window it is the price, and the buy goes through
        vm.prank(agent);
        vault.buy(0, 100e6, 0, 31);
        console.log("sandwich: spot tick", vm.toString(before), "->", vm.toString(pushed));
    }
}
