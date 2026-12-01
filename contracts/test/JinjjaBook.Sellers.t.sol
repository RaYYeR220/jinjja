// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {JinjjaBook} from "../src/JinjjaBook.sol";
import {BookBase} from "./BookBase.sol";

contract JinjjaBookSellersTest is BookBase {
    // ---------------------------------------------------------------- markets

    function test_addMarket_storesMarketAndCounts() public view {
        assertEq(book.marketCount(), 2);
        JinjjaBook.Market memory m = book.getMarket(1);
        assertEq(m.pool, address(flippedPool));
        assertFalse(m.baseIsToken0);
        assertEq(m.twapWindow, 300);
    }

    function test_addMarket_onlyOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        book.addMarket(address(pool), true, 300);
    }

    function test_addMarket_rejectsWindowOutsideRange() public {
        vm.startPrank(owner);
        vm.expectRevert(JinjjaBook.InvalidTwapWindow.selector);
        book.addMarket(address(pool), true, 59);
        vm.expectRevert(JinjjaBook.InvalidTwapWindow.selector);
        book.addMarket(address(pool), true, 601);
        vm.stopPrank();
    }

    function test_addMarket_rejectsNonPool() public {
        vm.prank(owner);
        vm.expectRevert();
        book.addMarket(alice, true, 300);
    }

    function test_getMarket_unknownReverts() public {
        vm.expectRevert(JinjjaBook.UnknownMarket.selector);
        book.getMarket(2);
    }

    function test_renounce_freezesMarkets() public {
        vm.prank(owner);
        book.renounceOwnership();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, owner));
        vm.prank(owner);
        book.addMarket(address(pool), true, 300);
    }

    function test_ownership_isTwoStep() public {
        vm.prank(owner);
        book.transferOwnership(alice);
        assertEq(book.owner(), owner);
        vm.prank(alice);
        book.acceptOwnership();
        assertEq(book.owner(), alice);
    }

    // ---------------------------------------------------------------- sellers

    function test_registerSeller_assignsSequentialIdsAndOperator() public {
        uint256 a = _register(alice);
        uint256 b = _register(bob);
        assertEq(a, 1);
        assertEq(b, 2);
        assertEq(book.sellerIdOf(alice), 1);
        JinjjaBook.Seller memory s = book.getSeller(a);
        assertEq(s.operator, alice);
        assertEq(s.payout, payout);
        assertEq(s.agentURI, "https://agent.example/card.json");
    }

    function test_registerSeller_onePerOperator() public {
        _register(alice);
        vm.expectRevert(JinjjaBook.AlreadyRegistered.selector);
        _register(alice);
    }

    function test_registerSeller_rejectsZeroPayout() public {
        vm.prank(alice);
        vm.expectRevert(JinjjaBook.ZeroAddress.selector);
        book.registerSeller(address(0), "");
    }

    function test_setPayoutAndURI_onlyByOperator() public {
        uint256 id = _register(alice);
        address newPayout = makeAddr("newPayout");
        vm.prank(alice);
        book.setPayout(newPayout);
        vm.prank(alice);
        book.setAgentURI("ipfs://card");
        JinjjaBook.Seller memory s = book.getSeller(id);
        assertEq(s.payout, newPayout);
        assertEq(s.agentURI, "ipfs://card");

        vm.prank(bob);
        vm.expectRevert(JinjjaBook.NotRegistered.selector);
        book.setPayout(newPayout);
    }

    function test_setPayout_rejectsZero() public {
        _register(alice);
        vm.prank(alice);
        vm.expectRevert(JinjjaBook.ZeroAddress.selector);
        book.setPayout(address(0));
    }

    // ---------------------------------------------------------------- bond

    function test_depositBond_pullsTokens() public {
        uint256 id = _seller(alice, 10e6);
        (uint256 bond, uint256 locked) = _bond(id);
        assertEq(bond, 10e6);
        assertEq(locked, 0);
        assertEq(usdt.balanceOf(address(book)), 10e6);
        assertEq(book.freeBond(id), 10e6);
    }

    function test_depositBond_requiresRegistration() public {
        usdt.mint(bob, 1e6);
        vm.startPrank(bob);
        usdt.approve(address(book), 1e6);
        vm.expectRevert(JinjjaBook.NotRegistered.selector);
        book.depositBond(1e6);
        vm.stopPrank();
    }

    function test_withdrawBond_paysOperatorUpToFree() public {
        uint256 id = _seller(alice, 10e6);
        _commit(alice, 0, 1); // locks 4 sales x 1.25 USDT = 5 USDT
        assertEq(book.freeBond(id), 5e6);

        vm.prank(alice);
        vm.expectRevert(JinjjaBook.InsufficientFreeBond.selector);
        book.withdrawBond(5e6 + 1);

        vm.prank(alice);
        book.withdrawBond(5e6);
        assertEq(usdt.balanceOf(alice), 5e6);
        (uint256 bond, uint256 locked) = _bond(id);
        assertEq(bond, 5e6);
        assertEq(locked, 5e6);
    }

    function testFuzz_withdrawBond_neverBelowLocked(uint96 deposit, uint96 withdrawAmt) public {
        deposit = uint96(bound(deposit, 5e6, 1e15));
        uint256 id = _seller(alice, deposit);
        _commit(alice, 0, 1);
        vm.prank(alice);
        if (withdrawAmt > deposit - 5e6) {
            vm.expectRevert(JinjjaBook.InsufficientFreeBond.selector);
            book.withdrawBond(withdrawAmt);
        } else {
            book.withdrawBond(withdrawAmt);
        }
        (uint256 bond, uint256 locked) = _bond(id);
        assertGe(bond, locked);
    }
}
