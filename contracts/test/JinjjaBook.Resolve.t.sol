// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {JinjjaBook} from "../src/JinjjaBook.sol";
import {BookBase} from "./BookBase.sol";

/// Timeline for a default commit at T0: saleEnd = T0+600, resolveAt = T0+4200, TWAP window 300 s,
/// start window [T0+300, T0+600], end window [T0+3900, T0+4200].
contract JinjjaBookResolveTest is BookBase {
    uint256 internal aliceId;

    function setUp() public override {
        super.setUp();
        aliceId = _seller(alice, 100e6);
    }

    function _priceAt(uint256 t, int24 tick) internal {
        vm.warp(t);
        pool.setTick(tick);
    }

    function _resolveAtEnd(uint256 id) internal returns (JinjjaBook.Signal memory) {
        vm.warp(T0 + 4200);
        book.resolve(id);
        return book.getSignal(id);
    }

    function test_resolve_tooEarly() public {
        uint256 id = _commit(alice, 0, 1);
        vm.warp(T0 + 4199);
        vm.expectRevert(JinjjaBook.TooEarly.selector);
        book.resolve(id);
    }

    function test_resolve_rightWhenPriceMovesWithCall() public {
        uint256 id = _commit(alice, 0, 1);
        book.reveal(id, 1, SALT);
        _priceAt(T0 + 1000, 100);

        vm.expectEmit(address(book));
        emit JinjjaBook.Resolved(id, aliceId, JinjjaBook.Outcome.Right, 0, 100, 0);
        JinjjaBook.Signal memory s = _resolveAtEnd(id);

        assertEq(uint8(s.outcome), uint8(JinjjaBook.Outcome.Right));
        assertEq(s.startTick, 0);
        assertEq(s.endTick, 100);
        (, uint256 locked) = _bond(aliceId);
        assertEq(locked, 0);
        assertEq(_stats(aliceId).right, 1);
        assertFalse(book.isOpen(id));
    }

    function test_resolve_rightOnDownCall() public {
        uint256 id = _commit(alice, 0, -1);
        book.reveal(id, -1, SALT);
        _priceAt(T0 + 1000, -60);
        assertEq(uint8(_resolveAtEnd(id).outcome), uint8(JinjjaBook.Outcome.Right));
    }

    function test_resolve_thresholdIsInclusive() public {
        uint256 id = _commit(alice, 0, 1);
        book.reveal(id, 1, SALT);
        _priceAt(T0 + 1000, 50);
        assertEq(uint8(_resolveAtEnd(id).outcome), uint8(JinjjaBook.Outcome.Right));
    }

    function test_resolve_wrongJustBelowThreshold() public {
        uint256 id = _commit(alice, 0, 1);
        book.reveal(id, 1, SALT);
        _priceAt(T0 + 1000, 49);
        assertEq(uint8(_resolveAtEnd(id).outcome), uint8(JinjjaBook.Outcome.Wrong));
    }

    function test_resolve_wrongOpensRefundWindowAndUnlocksUnsold() public {
        uint256 id = _commit(alice, 0, 1);
        _sell(id, buyer1, "p1");
        _sell(id, buyer2, "p2");
        book.reveal(id, 1, SALT);
        _priceAt(T0 + 1000, -100);

        JinjjaBook.Signal memory s = _resolveAtEnd(id);
        assertEq(uint8(s.outcome), uint8(JinjjaBook.Outcome.Wrong));
        assertEq(s.refundDeadline, T0 + 4200 + 1800);
        (, uint256 locked) = _bond(aliceId);
        assertEq(locked, 2_500_000); // 2 sold x 1.25 USDT stay locked
        assertEq(_stats(aliceId).wrong, 1);
        assertTrue(book.isOpen(id));
    }

    function test_resolve_unrevealedIsWrongEvenIfPriceMoved() public {
        uint256 id = _commit(alice, 0, 1);
        _priceAt(T0 + 1000, 500);
        assertEq(uint8(_resolveAtEnd(id).outcome), uint8(JinjjaBook.Outcome.Wrong));
    }

    function test_resolve_unsoldWrongCallStillCounts() public {
        uint256 id = _commit(alice, 0, 1);
        JinjjaBook.Signal memory s = _resolveAtEnd(id);
        assertEq(uint8(s.outcome), uint8(JinjjaBook.Outcome.Wrong));
        assertEq(_stats(aliceId).wrong, 1);
        (, uint256 locked) = _bond(aliceId);
        assertEq(locked, 0);
        assertFalse(book.isOpen(id));
    }

    function test_resolve_usesTimeWeightedWindows() public {
        uint256 id = _commit(alice, 0, 1);
        book.reveal(id, 1, SALT);
        _priceAt(T0 + 500, 300); // start window: 0 for 200 s, 300 for 100 s -> 100
        _priceAt(T0 + 4050, 500); // end window: 300 for 150 s, 500 for 150 s -> 400
        JinjjaBook.Signal memory s = _resolveAtEnd(id);
        assertEq(s.startTick, 100);
        assertEq(s.endTick, 400);
        assertEq(uint8(s.outcome), uint8(JinjjaBook.Outcome.Right));
    }

    function test_resolve_preCommitJumpGivesNoFreeMove() public {
        // The price jumped 30 s before the commit and then stayed flat. With the shortest allowed sale window
        // the start TWAP already contains only post-commit prices, so the lagging average cannot hand an up
        // call a move it did not predict.
        vm.warp(T0 - 30);
        pool.setTick(100);
        vm.warp(T0);
        bytes32 h = book.hashCall(alice, 0, 1, SALT);
        vm.prank(alice);
        uint256 id = book.commit(0, 300, 3600, 50, 1e6, 4, h);
        book.reveal(id, 1, SALT);
        vm.warp(T0 + 300 + 3600);
        book.resolve(id);
        JinjjaBook.Signal memory s = book.getSignal(id);
        assertEq(s.startTick, 100);
        assertEq(s.endTick, 100);
        assertEq(uint8(s.outcome), uint8(JinjjaBook.Outcome.Wrong));
    }

    function test_resolve_meanTickRoundsDown() public {
        uint256 id = _commit(alice, 0, 1);
        _priceAt(T0 + 300, -1);
        _priceAt(T0 + 400, 0); // start window: -1 for 100 s, 0 for 200 s -> -0.33 -> -1
        assertEq(_resolveAtEnd(id).startTick, -1);
    }

    function test_resolve_lateCallSeesSameWindows() public {
        uint256 id = _commit(alice, 0, 1);
        book.reveal(id, 1, SALT);
        _priceAt(T0 + 1000, 100);
        _priceAt(T0 + 4300, -900); // after resolveAt: must not matter
        vm.warp(T0 + 4200 + 1 days);
        book.resolve(id);
        JinjjaBook.Signal memory s = book.getSignal(id);
        assertEq(s.endTick, 100);
        assertEq(uint8(s.outcome), uint8(JinjjaBook.Outcome.Right));
    }

    function test_resolve_orientsWhenBaseIsToken1() public {
        uint256 id = _commit(alice, 1, 1);
        book.reveal(id, 1, SALT);
        vm.warp(T0 + 1000);
        flippedPool.setTick(-100); // USDT priced in WHSK falls = WHSK priced in USDT rises
        vm.warp(T0 + 4200);
        book.resolve(id);
        JinjjaBook.Signal memory s = book.getSignal(id);
        assertEq(s.startTick, 0);
        assertEq(s.endTick, 100);
        assertEq(uint8(s.outcome), uint8(JinjjaBook.Outcome.Right));
    }

    function test_resolve_voidWhenHistoryUnavailable() public {
        uint256 id = _commit(alice, 0, 1);
        _sell(id, buyer1, "p1");
        pool.setOldest(uint32(T0 + 3000));
        JinjjaBook.Signal memory s = _resolveAtEnd(id);
        assertEq(uint8(s.outcome), uint8(JinjjaBook.Outcome.Void));
        (, uint256 locked) = _bond(aliceId);
        assertEq(locked, 0);
        assertEq(_stats(aliceId).voided, 1);
        assertFalse(book.isOpen(id));
    }

    function test_resolve_emptyRevertIsNotVoid() public {
        uint256 id = _commit(alice, 0, 1);
        pool.setRevertEmpty(true);
        vm.warp(T0 + 4200);
        vm.expectRevert(JinjjaBook.ObserveFailed.selector);
        book.resolve(id);
    }

    function test_resolve_onlyOnce() public {
        uint256 id = _commit(alice, 0, 1);
        _resolveAtEnd(id);
        vm.expectRevert(JinjjaBook.NotOpen.selector);
        book.resolve(id);
    }

    function test_resolve_unknownSignal() public {
        vm.expectRevert(JinjjaBook.UnknownSignal.selector);
        book.resolve(7);
    }

    // ---------------------------------------------------------------- anchorStart

    function test_anchorStart_notBeforeSaleEnd() public {
        uint256 id = _commit(alice, 0, 1);
        vm.warp(T0 + 599);
        vm.expectRevert(JinjjaBook.TooEarly.selector);
        book.anchorStart(id);
    }

    function test_anchorStart_survivesLaterHistoryLoss() public {
        uint256 id = _commit(alice, 0, 1);
        _sell(id, buyer1, "p1");
        book.reveal(id, 1, SALT);
        _priceAt(T0 + 500, 300); // start TWAP 100
        vm.warp(T0 + 610);
        book.anchorStart(id);
        assertEq(book.getSignal(id).startTick, 100);
        assertTrue(book.getSignal(id).anchored);

        _priceAt(T0 + 1000, 60); // end TWAP 60: a 40-tick drop against an up call
        pool.setOldest(uint32(T0 + 3000)); // start window overwritten afterwards
        JinjjaBook.Signal memory s = _resolveAtEnd(id);
        assertEq(uint8(s.outcome), uint8(JinjjaBook.Outcome.Wrong));
        assertEq(s.startTick, 100);
        assertEq(s.endTick, 60);
    }

    function test_anchorStart_onlyOnceAndWhileOpen() public {
        uint256 id = _commit(alice, 0, 1);
        vm.warp(T0 + 600);
        book.anchorStart(id);
        vm.expectRevert(JinjjaBook.AlreadyAnchored.selector);
        book.anchorStart(id);

        uint256 id2 = _commit(alice, 1, 1);
        vm.warp(T0 + 600 + 4200);
        book.resolve(id2);
        vm.expectRevert(JinjjaBook.NotOpen.selector);
        book.anchorStart(id2);
    }

    function test_anchorStart_revertsWhenHistoryAlreadyGone() public {
        uint256 id = _commit(alice, 0, 1);
        pool.setOldest(uint32(T0 + 2000));
        vm.warp(T0 + 2500);
        vm.expectRevert(bytes("OLD"));
        book.anchorStart(id);
    }
}
