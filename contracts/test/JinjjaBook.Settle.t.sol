// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {JinjjaBook} from "../src/JinjjaBook.sol";
import {BookBase} from "./BookBase.sol";

/// Refunds and slashing after a WRONG call with two sales of 1 USDT each (lock 1.25 USDT per sale).
contract JinjjaBookSettleTest is BookBase {
    uint256 internal aliceId;
    uint256 internal sid;
    uint256 internal constant DEADLINE = T0 + 4200 + 1800;

    function setUp() public override {
        super.setUp();
        aliceId = _seller(alice, 10e6);
        sid = _commit(alice, 0, 1);
        _sell(sid, buyer1, "p1");
        _sell(sid, buyer2, "p2");
        vm.warp(T0 + 4200);
        book.resolve(sid); // unrevealed -> WRONG
    }

    // ---------------------------------------------------------------- refunds

    function test_recordRefund_onTimeUnlocksSale() public {
        vm.expectEmit(address(book));
        emit JinjjaBook.RefundRecorded(sid, aliceId, 0, "r1", HSP_REFUND_TX, 1e6, true);
        _refund(sid, 0, "r1");

        assertEq(uint8(book.getSale(sid, 0).state), uint8(JinjjaBook.SaleState.Refunded));
        (uint256 bond, uint256 locked) = _bond(aliceId);
        assertEq(bond, 10e6);
        assertEq(locked, 1_250_000);
        JinjjaBook.Stats memory st = _stats(aliceId);
        assertEq(st.refunded, 1);
        assertEq(st.refundedOnTime, 1);
        assertTrue(book.isOpen(sid));

        _refund(sid, 1, "r2");
        (, locked) = _bond(aliceId);
        assertEq(locked, 0);
        assertFalse(book.isOpen(sid));
        assertEq(book.openSignal(aliceId, 0), 0);
    }

    function test_recordRefund_lateStillAcceptedButNotOnTime() public {
        vm.warp(DEADLINE + 1);
        _refund(sid, 0, "r1");
        JinjjaBook.Stats memory st = _stats(aliceId);
        assertEq(st.refunded, 1);
        assertEq(st.refundedOnTime, 0);
    }

    function test_recordRefund_atDeadlineIsOnTime() public {
        vm.warp(DEADLINE);
        _refund(sid, 0, "r1");
        assertEq(_stats(aliceId).refundedOnTime, 1);
    }

    function test_recordRefund_requiresFullAmount() public {
        bytes memory sig = _signRefund(sid, 0, "r1", 1e6 - 1);
        vm.expectRevert(JinjjaBook.RefundTooSmall.selector);
        book.recordRefund(sid, 0, "r1", HSP_REFUND_TX, 1e6 - 1, sig);
    }

    function test_recordRefund_rejectsBadSignature() public {
        bytes memory sig = _signRefund(sid, 0, "r1", 1e6);
        vm.expectRevert(JinjjaBook.BadSignature.selector);
        book.recordRefund(sid, 1, "r1", HSP_REFUND_TX, 1e6, sig);
    }

    function test_recordRefund_refIsUnique() public {
        _refund(sid, 0, "r1");
        bytes memory sig = _signRefund(sid, 1, "r1", 1e6);
        vm.expectRevert(JinjjaBook.RefundRefUsed.selector);
        book.recordRefund(sid, 1, "r1", HSP_REFUND_TX, 1e6, sig);
    }

    function test_recordRefund_saleSettledOnlyOnce() public {
        _refund(sid, 0, "r1");
        bytes memory sig = _signRefund(sid, 0, "r9", 1e6);
        vm.expectRevert(JinjjaBook.SaleNotPending.selector);
        book.recordRefund(sid, 0, "r9", HSP_REFUND_TX, 1e6, sig);
    }

    function test_recordRefund_unknownSaleIndex() public {
        bytes memory sig = _signRefund(sid, 2, "r1", 1e6);
        vm.expectRevert(JinjjaBook.SaleNotPending.selector);
        book.recordRefund(sid, 2, "r1", HSP_REFUND_TX, 1e6, sig);
    }

    function test_recordRefund_onlyOnWrongSignals() public {
        _seller(bob, 10e6);
        uint256 open = _commit(bob, 0, 1);
        _sell(open, buyer1, "pb1");
        bytes memory sig = _signRefund(open, 0, "r1", 1e6);
        vm.expectRevert(JinjjaBook.NotWrong.selector);
        book.recordRefund(open, 0, "r1", HSP_REFUND_TX, 1e6, sig);
    }

    // ---------------------------------------------------------------- slashing

    function test_slash_beforeDeadlineReverts() public {
        vm.warp(DEADLINE);
        vm.expectRevert(JinjjaBook.RefundWindowOpen.selector);
        book.slash(sid, 0);
    }

    function test_slash_paysBuyerFromBond() public {
        vm.warp(DEADLINE + 1);
        vm.expectEmit(address(book));
        emit JinjjaBook.Slashed(sid, aliceId, buyer1, 0, 1_250_000);
        vm.prank(makeAddr("keeper"));
        book.slash(sid, 0);

        assertEq(usdt.balanceOf(buyer1), 1_250_000);
        (uint256 bond, uint256 locked) = _bond(aliceId);
        assertEq(bond, 8_750_000);
        assertEq(locked, 1_250_000);
        assertEq(usdt.balanceOf(address(book)), 8_750_000);
        assertEq(_stats(aliceId).slashed, 1);
        assertEq(uint8(book.getSale(sid, 0).state), uint8(JinjjaBook.SaleState.Slashed));
    }

    function test_slash_onlyOncePerSaleAndBlocksLateRefund() public {
        vm.warp(DEADLINE + 1);
        book.slash(sid, 0);
        vm.expectRevert(JinjjaBook.SaleNotPending.selector);
        book.slash(sid, 0);
        bytes memory sig = _signRefund(sid, 0, "r1", 1e6);
        vm.expectRevert(JinjjaBook.SaleNotPending.selector);
        book.recordRefund(sid, 0, "r1", HSP_REFUND_TX, 1e6, sig);
    }

    function test_slash_mixedSettlementClosesSignal() public {
        _refund(sid, 0, "r1");
        vm.warp(DEADLINE + 1);
        book.slash(sid, 1);
        assertFalse(book.isOpen(sid));
        (uint256 bond, uint256 locked) = _bond(aliceId);
        assertEq(bond, 8_750_000);
        assertEq(locked, 0);
        assertEq(book.freeBond(aliceId), 8_750_000);
    }

    function test_slash_onlyOnWrongSignals() public {
        _seller(bob, 10e6);
        uint256 id = _commit(bob, 0, 1);
        _sell(id, buyer1, "pb1");
        book.reveal(id, 1, SALT);
        vm.warp(vm.getBlockTimestamp() + 1000);
        pool.setTick(100);
        vm.warp(T0 + 4200 + 4200);
        book.resolve(id);
        assertEq(uint8(book.getSignal(id).outcome), uint8(JinjjaBook.Outcome.Right));
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.expectRevert(JinjjaBook.NotWrong.selector);
        book.slash(id, 0);
    }

    function test_slash_overpaidSaleIsCoveredAtPrice() public {
        _seller(bob, 10e6);
        uint256 id = _commit(bob, 0, 1);
        bytes memory sig = _signSale(id, buyer1, "pb-over", 2e6, uint64(vm.getBlockTimestamp()));
        book.recordSale(id, buyer1, "pb-over", HSP_TX, 133, 2e6, uint64(vm.getBlockTimestamp()), sig);
        vm.warp(vm.getBlockTimestamp() + 600 + 3600);
        book.resolve(id);
        vm.warp(vm.getBlockTimestamp() + 1801);
        book.slash(id, 0);
        // the lock was sized at price x 1.25; an overpayment is not covered beyond it
        assertEq(usdt.balanceOf(buyer1), 1_250_000);
        (uint256 bond, uint256 locked) = _bond(2);
        assertEq(bond, 8_750_000);
        assertEq(locked, 0);
    }
}
