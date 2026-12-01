// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {JinjjaBook} from "../src/JinjjaBook.sol";
import {BookBase} from "./BookBase.sol";

contract JinjjaBookCommitTest is BookBase {
    uint256 internal aliceId;

    function setUp() public override {
        super.setUp();
        aliceId = _seller(alice, 100e6);
    }

    function _try(uint32 saleWindow, uint32 horizon, uint16 thr, uint96 price, uint16 maxSales, bytes4 err)
        internal
    {
        bytes32 h =
            book.hashCall(alice, 0, 1, keccak256(abi.encode(saleWindow, horizon, thr, price, maxSales)));
        vm.prank(alice);
        if (err != bytes4(0)) vm.expectRevert(err);
        book.commit(0, saleWindow, horizon, thr, price, maxSales, h);
    }

    function test_hashCall_matchesDocumentedPreimage() public view {
        bytes32 expected =
            keccak256(abi.encode(block.chainid, address(book), alice, uint8(0), int8(-1), SALT));
        assertEq(book.hashCall(alice, 0, -1, SALT), expected);
    }

    function test_commit_storesSignalAndLocksBond() public {
        bytes32 h = book.hashCall(alice, 0, 1, SALT);
        vm.expectEmit(address(book));
        emit JinjjaBook.Committed(1, aliceId, 0, h, uint64(T0 + 600), uint64(T0 + 4200), 50, 1e6, 4);
        uint256 id = _commit(alice, 0, 1);
        assertEq(id, 1);

        JinjjaBook.Signal memory s = book.getSignal(id);
        assertEq(s.sellerId, aliceId);
        assertEq(s.marketId, 0);
        assertEq(s.committedAt, T0);
        assertEq(s.saleEnd, T0 + 600);
        assertEq(s.resolveAt, T0 + 4200);
        assertEq(s.thresholdBps, 50);
        assertEq(s.price, 1e6);
        assertEq(s.maxSales, 4);
        assertEq(s.sales, 0);
        assertEq(s.direction, 0);
        assertEq(uint8(s.outcome), uint8(JinjjaBook.Outcome.Open));
        assertEq(s.commitHash, h);

        (, uint256 locked) = _bond(aliceId);
        assertEq(locked, 5e6);
        assertEq(_stats(aliceId).calls, 1);
        assertTrue(book.isOpen(id));
        assertEq(book.openSignal(aliceId, 0), id);
    }

    function test_commit_lockIsPriceTimesMaxSalesTimes125Percent() public {
        bytes32 h = book.hashCall(alice, 0, 1, SALT);
        vm.prank(alice);
        book.commit(0, 600, 3600, 50, 2_400_000, 7, h);
        (, uint256 locked) = _bond(aliceId);
        assertEq(locked, 21_000_000); // 2.4 * 7 * 1.25
    }

    function test_commit_saleWindowBounds() public {
        // absolute bounds, on a market whose TWAP window is the 60 s minimum
        vm.prank(owner);
        uint8 fast = book.addMarket(address(pool), true, 60);
        bytes32 h = book.hashCall(alice, fast, 1, SALT);
        vm.startPrank(alice);
        vm.expectRevert(JinjjaBook.InvalidSaleWindow.selector);
        book.commit(fast, 59, 3600, 50, 1e6, 1, h);
        book.commit(fast, 60, 3600, 50, 1e6, 1, h);
        vm.stopPrank();
        _try(1801, 3600, 50, 1e6, 1, JinjjaBook.InvalidSaleWindow.selector);
    }

    function test_commit_saleWindowMustCoverTwapWindow() public {
        // market 0 averages 300 s: a shorter sale window would let pre-commit prices into the start TWAP
        _try(299, 3600, 50, 1e6, 1, JinjjaBook.InvalidSaleWindow.selector);
        _try(300, 3600, 50, 1e6, 1, bytes4(0));
    }

    function test_commit_saleWindowUpperBoundAccepted() public {
        _try(1800, 3600, 50, 1e6, 1, bytes4(0));
    }

    function test_commit_horizonBounds() public {
        _try(600, 599, 50, 1e6, 1, JinjjaBook.InvalidHorizon.selector);
        _try(600, 21_601, 50, 1e6, 1, JinjjaBook.InvalidHorizon.selector);
        _try(600, 21_600, 50, 1e6, 1, bytes4(0));
    }

    function test_commit_thresholdBounds() public {
        _try(600, 3600, 0, 1e6, 1, JinjjaBook.InvalidThreshold.selector);
        _try(600, 3600, 2001, 1e6, 1, JinjjaBook.InvalidThreshold.selector);
        _try(600, 3600, 2000, 1e6, 1, bytes4(0));
    }

    function test_commit_maxSalesAndPriceBounds() public {
        _try(600, 3600, 50, 1e6, 0, JinjjaBook.InvalidMaxSales.selector);
        _try(600, 3600, 50, 1e6, 51, JinjjaBook.InvalidMaxSales.selector);
        _try(600, 3600, 50, 0, 1, JinjjaBook.InvalidPrice.selector);
        _try(600, 3600, 50, 1e6, 50, bytes4(0));
    }

    function test_commit_unknownMarket() public {
        bytes32 h = book.hashCall(alice, 2, 1, SALT);
        vm.prank(alice);
        vm.expectRevert(JinjjaBook.UnknownMarket.selector);
        book.commit(2, 600, 3600, 50, 1e6, 4, h);
    }

    function test_commit_requiresRegisteredSeller() public {
        bytes32 h = book.hashCall(bob, 0, 1, SALT);
        vm.prank(bob);
        vm.expectRevert(JinjjaBook.NotRegistered.selector);
        book.commit(0, 600, 3600, 50, 1e6, 4, h);
    }

    function test_commit_requiresFreeBond() public {
        _seller(bob, 4_999_999);
        bytes32 h = book.hashCall(bob, 0, 1, SALT);
        vm.prank(bob);
        vm.expectRevert(JinjjaBook.InsufficientFreeBond.selector);
        book.commit(0, 600, 3600, 50, 1e6, 4, h);
    }

    function test_commit_oneOpenSignalPerSellerAndMarket() public {
        uint256 first = _commit(alice, 0, 1);
        bytes32 h = book.hashCall(alice, 0, -1, keccak256("other"));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(JinjjaBook.SlotBusy.selector, first));
        book.commit(0, 600, 3600, 50, 1e6, 4, h);

        // another market is a different slot
        _commit(alice, 1, 1);
        // another seller is a different slot
        _seller(bob, 10e6);
        _commit(bob, 0, -1);
    }

    function test_commit_rejectsReusedCommitHash() public {
        uint256 id = _commit(alice, 0, 1);
        vm.warp(T0 + 4200);
        book.resolve(id); // closes the slot (unrevealed, no sales)
        bytes32 h = book.hashCall(alice, 0, 1, SALT);
        vm.prank(alice);
        vm.expectRevert(JinjjaBook.CommitReused.selector);
        book.commit(0, 600, 3600, 50, 1e6, 4, h);
    }

    function test_commit_copiedHashCannotBlockTheSeller() public {
        // bob front-runs alice's pending commit with her exact hash; it cannot block her (and bob can never
        // reveal it, since the preimage binds alice as operator)
        _seller(bob, 10e6);
        bytes32 aliceHash = book.hashCall(alice, 0, 1, SALT);
        vm.prank(bob);
        uint256 copy = book.commit(0, 600, 3600, 50, 1, 1, aliceHash);
        vm.prank(alice);
        uint256 real = book.commit(0, 600, 3600, 50, 1e6, 4, aliceHash);
        book.reveal(real, 1, SALT);
        vm.expectRevert(JinjjaBook.BadReveal.selector);
        book.reveal(copy, 1, SALT);
    }

    function test_commit_slotFreesAfterResolution() public {
        uint256 id = _commit(alice, 0, 1);
        book.reveal(id, 1, SALT);
        vm.warp(T0 + 4200);
        book.resolve(id);
        assertFalse(book.isOpen(id));
        bytes32 h = book.hashCall(alice, 0, 1, keccak256("next"));
        vm.prank(alice);
        uint256 next = book.commit(0, 600, 3600, 50, 1e6, 4, h);
        assertEq(next, 2);
    }

    function test_commit_slotStaysBusyUntilWrongSalesSettle() public {
        uint256 id = _commit(alice, 0, 1);
        _sell(id, buyer1, "pay-1");
        vm.warp(T0 + 4200);
        book.resolve(id); // unrevealed -> WRONG with one unsettled sale
        assertTrue(book.isOpen(id));

        bytes32 h = book.hashCall(alice, 0, 1, keccak256("next"));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(JinjjaBook.SlotBusy.selector, id));
        book.commit(0, 600, 3600, 50, 1e6, 4, h);

        _refund(id, 0, "refund-1");
        assertFalse(book.isOpen(id));
        vm.prank(alice);
        book.commit(0, 600, 3600, 50, 1e6, 4, h);
    }
}
