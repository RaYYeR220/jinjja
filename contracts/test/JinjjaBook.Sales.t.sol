// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {JinjjaBook} from "../src/JinjjaBook.sol";
import {BookBase} from "./BookBase.sol";

contract JinjjaBookSalesTest is BookBase {
    uint256 internal aliceId;
    uint256 internal sid;

    function setUp() public override {
        super.setUp();
        aliceId = _seller(alice, 100e6);
        sid = _commit(alice, 0, 1);
    }

    function _record(address buyer, bytes32 ref, uint256 amount, uint64 paidAt, bytes memory sig)
        internal
        returns (uint256)
    {
        return book.recordSale(sid, buyer, ref, HSP_TX, 133, amount, paidAt, sig);
    }

    function test_recordSale_storesSaleAndEmits() public {
        vm.warp(T0 + 100);
        bytes memory sig = _signSale(sid, buyer1, "pay-1", 1e6, uint64(T0 + 90));
        vm.expectEmit(address(book));
        emit JinjjaBook.SaleRecorded(sid, aliceId, buyer1, 0, "pay-1", HSP_TX, 133, 1e6, uint64(T0 + 90));
        vm.prank(makeAddr("anyRelayer"));
        uint256 idx = _record(buyer1, "pay-1", 1e6, uint64(T0 + 90), sig);
        assertEq(idx, 0);

        JinjjaBook.Sale memory sale = book.getSale(sid, 0);
        assertEq(sale.buyer, buyer1);
        assertEq(sale.amount, 1e6);
        assertEq(uint8(sale.state), uint8(JinjjaBook.SaleState.Paid));
        assertEq(book.getSignal(sid).sales, 1);
        assertEq(_stats(aliceId).sold, 1);
        assertTrue(book.paymentRefUsed("pay-1"));
    }

    function test_recordSale_rejectsNonAttestorSignature() public {
        bytes32 digest = book.saleDigest(sid, buyer1, "pay-1", HSP_TX, 133, 1e6, uint64(T0));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(0xBAD, digest);
        vm.expectRevert(JinjjaBook.BadSignature.selector);
        _record(buyer1, "pay-1", 1e6, uint64(T0), abi.encodePacked(r, s, v));
    }

    function test_recordSale_rejectsTamperedFields() public {
        bytes memory sig = _signSale(sid, buyer1, "pay-1", 1e6, uint64(T0));
        vm.expectRevert(JinjjaBook.BadSignature.selector);
        _record(buyer2, "pay-1", 1e6, uint64(T0), sig);
        vm.expectRevert(JinjjaBook.BadSignature.selector);
        _record(buyer1, "pay-1", 2e6, uint64(T0), sig);
        vm.expectRevert(JinjjaBook.BadSignature.selector);
        book.recordSale(sid, buyer1, "pay-1", keccak256("other tx"), 133, 1e6, uint64(T0), sig);
        vm.expectRevert(JinjjaBook.BadSignature.selector);
        book.recordSale(sid, buyer1, "pay-1", HSP_TX, 11155111, 1e6, uint64(T0), sig);
    }

    function test_recordSale_signatureIsBoundToSignal() public {
        _seller(bob, 10e6);
        uint256 other = _commit(bob, 0, 1);
        bytes memory sig = _signSale(sid, buyer1, "pay-1", 1e6, uint64(T0));
        vm.expectRevert(JinjjaBook.BadSignature.selector);
        book.recordSale(other, buyer1, "pay-1", HSP_TX, 133, 1e6, uint64(T0), sig);
    }

    function test_recordSale_paidAtMustBeInsideSaleWindow() public {
        vm.warp(T0 + 700);
        bytes memory early = _signSale(sid, buyer1, "pay-early", 1e6, uint64(T0 - 1));
        vm.expectRevert(JinjjaBook.PaidOutsideWindow.selector);
        _record(buyer1, "pay-early", 1e6, uint64(T0 - 1), early);

        bytes memory late = _signSale(sid, buyer1, "pay-late", 1e6, uint64(T0 + 601));
        vm.expectRevert(JinjjaBook.PaidOutsideWindow.selector);
        _record(buyer1, "pay-late", 1e6, uint64(T0 + 601), late);

        // paid exactly at saleEnd, recorded after it: accepted
        bytes memory edge = _signSale(sid, buyer1, "pay-edge", 1e6, uint64(T0 + 600));
        _record(buyer1, "pay-edge", 1e6, uint64(T0 + 600), edge);
    }

    function test_recordSale_rejectsUnderpayment() public {
        bytes memory sig = _signSale(sid, buyer1, "pay-1", 1e6 - 1, uint64(T0));
        vm.expectRevert(JinjjaBook.Underpaid.selector);
        _record(buyer1, "pay-1", 1e6 - 1, uint64(T0), sig);
    }

    function test_recordSale_capsAtMaxSales() public {
        _sell(sid, buyer1, "p1");
        _sell(sid, buyer1, "p2");
        _sell(sid, buyer2, "p3");
        _sell(sid, buyer2, "p4");
        bytes memory sig = _signSale(sid, buyer1, "p5", 1e6, uint64(T0));
        vm.expectRevert(JinjjaBook.SoldOut.selector);
        _record(buyer1, "p5", 1e6, uint64(T0), sig);
    }

    function test_recordSale_paymentRefIsGloballyUnique() public {
        _sell(sid, buyer1, "pay-1");
        bytes memory again = _signSale(sid, buyer1, "pay-1", 1e6, uint64(T0));
        vm.expectRevert(JinjjaBook.PaymentRefUsed.selector);
        _record(buyer1, "pay-1", 1e6, uint64(T0), again);

        _seller(bob, 10e6);
        uint256 other = _commit(bob, 0, 1);
        bytes32 digest = book.saleDigest(other, buyer1, "pay-1", HSP_TX, 133, 1e6, uint64(T0));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(attestorPk, digest);
        vm.expectRevert(JinjjaBook.PaymentRefUsed.selector);
        book.recordSale(other, buyer1, "pay-1", HSP_TX, 133, 1e6, uint64(T0), abi.encodePacked(r, s, v));
    }

    function test_recordSale_rejectsZeroBuyer() public {
        bytes memory sig = _signSale(sid, address(0), "pay-1", 1e6, uint64(T0));
        vm.expectRevert(JinjjaBook.ZeroAddress.selector);
        _record(address(0), "pay-1", 1e6, uint64(T0), sig);
    }

    function test_recordSale_rejectedAfterResolution() public {
        bytes memory sig = _signSale(sid, buyer1, "pay-1", 1e6, uint64(T0 + 10));
        vm.warp(T0 + 4200);
        book.resolve(sid);
        vm.expectRevert(JinjjaBook.NotOpen.selector);
        _record(buyer1, "pay-1", 1e6, uint64(T0 + 10), sig);
    }

    function test_recordSale_unknownSignal() public {
        bytes memory sig = _signSale(99, buyer1, "pay-1", 1e6, uint64(T0));
        vm.expectRevert(JinjjaBook.UnknownSignal.selector);
        book.recordSale(99, buyer1, "pay-1", HSP_TX, 133, 1e6, uint64(T0), sig);
    }

    // ---------------------------------------------------------------- reveal

    function test_reveal_byAnyoneWithPreimage() public {
        vm.expectEmit(address(book));
        emit JinjjaBook.Revealed(sid, 1, SALT);
        vm.prank(buyer1);
        book.reveal(sid, 1, SALT);
        assertEq(book.getSignal(sid).direction, 1);
    }

    function test_reveal_rejectsWrongPreimage() public {
        vm.expectRevert(JinjjaBook.BadReveal.selector);
        book.reveal(sid, -1, SALT);
        vm.expectRevert(JinjjaBook.BadReveal.selector);
        book.reveal(sid, 1, keccak256("nope"));
    }

    function test_reveal_rejectsInvalidDirection() public {
        vm.expectRevert(JinjjaBook.InvalidDirection.selector);
        book.reveal(sid, 0, SALT);
        vm.expectRevert(JinjjaBook.InvalidDirection.selector);
        book.reveal(sid, 2, SALT);
    }

    function test_reveal_onlyOnce() public {
        book.reveal(sid, 1, SALT);
        vm.expectRevert(JinjjaBook.AlreadyRevealed.selector);
        book.reveal(sid, 1, SALT);
    }

    function test_reveal_notAfterResolution() public {
        vm.warp(T0 + 4200);
        book.resolve(sid);
        vm.expectRevert(JinjjaBook.NotOpen.selector);
        book.reveal(sid, 1, SALT);
    }
}
