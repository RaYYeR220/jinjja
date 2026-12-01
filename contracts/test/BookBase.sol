// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {JinjjaBook} from "../src/JinjjaBook.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockV3Pool} from "./mocks/MockV3Pool.sol";

abstract contract BookBase is Test {
    uint256 internal constant T0 = 1_800_000_000;

    JinjjaBook internal book;
    MockERC20 internal usdt;
    MockERC20 internal whsk;
    MockV3Pool internal pool; // token0 = WHSK (base), token1 = USDT
    MockV3Pool internal flippedPool; // token0 = USDT, token1 = WHSK (base)

    uint256 internal attestorPk = 0xA77E57;
    address internal attestor;
    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal buyer1 = makeAddr("buyer1");
    address internal buyer2 = makeAddr("buyer2");
    address internal payout = makeAddr("payout");

    bytes32 internal constant SALT = keccak256("salt");
    bytes32 internal constant HSP_TX = keccak256("hsptx");
    bytes32 internal constant HSP_REFUND_TX = keccak256("hsprefund");

    function setUp() public virtual {
        vm.warp(T0);
        attestor = vm.addr(attestorPk);
        usdt = new MockERC20("Tether USD", "USDT", 6);
        whsk = new MockERC20("Wrapped HSK", "WHSK", 18);
        pool = new MockV3Pool(address(whsk), address(usdt), 3000, 0);
        flippedPool = new MockV3Pool(address(usdt), address(whsk), 3000, 0);
        book = new JinjjaBook(IERC20(address(usdt)), attestor, owner);
        vm.startPrank(owner);
        book.addMarket(address(pool), true, 300);
        book.addMarket(address(flippedPool), false, 300);
        vm.stopPrank();
    }

    function _register(address op) internal returns (uint256 id) {
        vm.prank(op);
        id = book.registerSeller(payout, "https://agent.example/card.json");
    }

    function _fund(address op, uint256 amount) internal {
        usdt.mint(op, amount);
        vm.startPrank(op);
        usdt.approve(address(book), amount);
        book.depositBond(amount);
        vm.stopPrank();
    }

    function _seller(address op, uint256 bond) internal returns (uint256 id) {
        id = _register(op);
        if (bond > 0) _fund(op, bond);
    }

    /// @dev Commits with saleWindow 10 min, horizon 1 h, threshold 50 bps, price 1 USDT, 4 sales.
    function _commit(address op, uint8 marketId, int8 direction) internal returns (uint256 id) {
        bytes32 h = book.hashCall(op, marketId, direction, SALT);
        vm.prank(op);
        id = book.commit(marketId, 600, 3600, 50, 1e6, 4, h);
    }

    function _signSale(uint256 signalId, address buyer, bytes32 paymentRef, uint256 amount, uint64 paidAt)
        internal
        view
        returns (bytes memory)
    {
        bytes32 digest = book.saleDigest(signalId, buyer, paymentRef, HSP_TX, 133, amount, paidAt);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(attestorPk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _sell(uint256 signalId, address buyer, bytes32 paymentRef) internal returns (uint256 idx) {
        uint64 paidAt = uint64(vm.getBlockTimestamp());
        bytes memory sig = _signSale(signalId, buyer, paymentRef, 1e6, paidAt);
        idx = book.recordSale(signalId, buyer, paymentRef, HSP_TX, 133, 1e6, paidAt, sig);
    }

    function _signRefund(uint256 signalId, uint256 idx, bytes32 refundRef, uint256 amount)
        internal
        view
        returns (bytes memory)
    {
        bytes32 digest = book.refundDigest(signalId, idx, refundRef, HSP_REFUND_TX, amount);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(attestorPk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _refund(uint256 signalId, uint256 idx, bytes32 refundRef) internal {
        bytes memory sig = _signRefund(signalId, idx, refundRef, 1e6);
        book.recordRefund(signalId, idx, refundRef, HSP_REFUND_TX, 1e6, sig);
    }

    function _bond(uint256 sellerId) internal view returns (uint256 bond, uint256 locked) {
        JinjjaBook.Seller memory s = book.getSeller(sellerId);
        return (s.bond, s.locked);
    }

    function _stats(uint256 sellerId) internal view returns (JinjjaBook.Stats memory) {
        return book.getSeller(sellerId).stats;
    }
}
