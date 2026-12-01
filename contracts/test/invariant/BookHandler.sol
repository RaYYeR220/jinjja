// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {JinjjaBook} from "../../src/JinjjaBook.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {MockV3Pool} from "../mocks/MockV3Pool.sol";

/// @notice Drives the book through random but valid sequences of seller, sale, resolution and settlement actions.
contract BookHandler is Test {
    JinjjaBook public immutable book;
    MockERC20 public immutable usdt;
    MockV3Pool[2] public pools;
    uint256 internal immutable attestorPk;

    address[3] public sellers;
    address[3] public buyers;

    uint256[] public signalIds;
    mapping(uint256 => int8) public directionOf;
    mapping(uint256 => bytes32) public saltOf;
    uint256 internal nonce;

    // ghosts
    bool public slashExceededCover;
    bool public slashMismatch;
    uint256 public slashes;
    uint256 public refunds;
    uint256 public resolutions;
    uint256 public sales;
    uint256 public rights;
    uint256 public wrongs;
    uint256 public voids;

    constructor(JinjjaBook book_, MockERC20 usdt_, MockV3Pool pool0, MockV3Pool pool1, uint256 attestorPk_) {
        book = book_;
        usdt = usdt_;
        pools[0] = pool0;
        pools[1] = pool1;
        attestorPk = attestorPk_;
        for (uint256 i; i < 3; ++i) {
            sellers[i] = makeAddr(string.concat("seller", vm.toString(i)));
            buyers[i] = makeAddr(string.concat("buyer", vm.toString(i)));
            vm.startPrank(sellers[i]);
            book.registerSeller(makeAddr("payout"), "");
            usdt_.mint(sellers[i], 100e6);
            usdt_.approve(address(book_), 100e6);
            book_.depositBond(100e6);
            vm.stopPrank();
        }
    }

    function signalCount() external view returns (uint256) {
        return signalIds.length;
    }

    // ------------------------------------------------------------------ bond

    function deposit(uint256 who, uint256 amount) external {
        address op = sellers[who % 3];
        amount = bound(amount, 0, 200e6);
        usdt.mint(op, amount);
        vm.startPrank(op);
        usdt.approve(address(book), amount);
        book.depositBond(amount);
        vm.stopPrank();
    }

    function withdraw(uint256 who, uint256 amount) external {
        address op = sellers[who % 3];
        uint256 free = book.freeBond(book.sellerIdOf(op));
        amount = bound(amount, 0, free);
        vm.prank(op);
        book.withdrawBond(amount);
    }

    // ------------------------------------------------------------------ calls

    function commit(uint256 who, uint256 market, bool up, uint96 price, uint16 maxSales, uint32 saleWindow)
        external
    {
        address op = sellers[who % 3];
        uint256 sellerId = book.sellerIdOf(op);
        uint8 marketId = uint8(market % 2);
        if (book.openSignal(sellerId, marketId) != 0) return;
        price = uint96(bound(price, 1, 1e6));
        maxSales = uint16(bound(maxSales, 1, 20));
        saleWindow = uint32(bound(saleWindow, 300, 1800));
        uint256 lock = (uint256(price) * 125 / 100) * maxSales;
        if (lock > book.freeBond(sellerId)) return;
        int8 dir = up ? int8(1) : int8(-1);
        bytes32 salt = keccak256(abi.encode(++nonce));
        bytes32 h = book.hashCall(op, marketId, dir, salt);
        vm.prank(op);
        uint256 id = book.commit(marketId, saleWindow, 600, 10, price, maxSales, h);
        signalIds.push(id);
        directionOf[id] = dir;
        saltOf[id] = salt;
    }

    uint8 internal constant FOR_SALE = 0;
    uint8 internal constant FOR_REVEAL = 1;
    uint8 internal constant FOR_ANCHOR = 2;
    uint8 internal constant FOR_RESOLVE = 3;
    uint8 internal constant FOR_REFUND = 4;
    uint8 internal constant FOR_SLASH = 5;

    /// @dev First signal, scanning from `pick`, that the action can apply to (0 if none).
    function _find(uint256 pick, uint8 kind) internal view returns (uint256) {
        uint256 n = signalIds.length;
        for (uint256 i; i < n; ++i) {
            uint256 id = signalIds[(pick % n + i) % n];
            JinjjaBook.Signal memory s = book.getSignal(id);
            bool open = s.outcome == JinjjaBook.Outcome.Open;
            bool wrongWithSales = s.outcome == JinjjaBook.Outcome.Wrong && s.settled < s.sales;
            if (kind == FOR_SALE && open && s.sales < s.maxSales) return id;
            if (kind == FOR_REVEAL && open && s.direction == 0) return id;
            if (kind == FOR_ANCHOR && open && !s.anchored && vm.getBlockTimestamp() >= s.saleEnd) return id;
            if (kind == FOR_RESOLVE && open && vm.getBlockTimestamp() >= s.resolveAt) return id;
            // seller 3 never refunds, so its wrong calls are left for slashing
            if (kind == FOR_REFUND && wrongWithSales && s.sellerId != 3) return id;
            if (kind == FOR_SLASH && wrongWithSales && vm.getBlockTimestamp() > s.refundDeadline) return id;
        }
        return 0;
    }

    function _pendingSale(uint256 id, uint256 seed)
        internal
        view
        returns (uint256 idx, JinjjaBook.Sale memory sale)
    {
        uint256 n = book.getSignal(id).sales;
        for (uint256 i; i < n; ++i) {
            idx = (seed % n + i) % n;
            sale = book.getSale(id, idx);
            if (sale.state == JinjjaBook.SaleState.Paid) return (idx, sale);
        }
        revert("no pending sale");
    }

    function recordSale(uint256 pick, uint256 buyerSeed, uint256 extra) external {
        uint256 id = _find(pick, FOR_SALE);
        if (id == 0) return;
        JinjjaBook.Signal memory s = book.getSignal(id);
        uint64 paidAt = uint64(vm.getBlockTimestamp() > s.saleEnd ? s.saleEnd : vm.getBlockTimestamp());
        uint256 amount = uint256(s.price) + bound(extra, 0, s.price);
        address buyer = buyers[buyerSeed % 3];
        bytes32 ref = keccak256(abi.encode("pay", ++nonce));
        bytes32 digest = book.saleDigest(id, buyer, ref, bytes32(0), 133, amount, paidAt);
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(attestorPk, digest);
        book.recordSale(id, buyer, ref, bytes32(0), 133, amount, paidAt, abi.encodePacked(r, sg, v));
        sales++;
    }

    function reveal(uint256 pick) external {
        uint256 id = _find(pick, FOR_REVEAL);
        if (id == 0) return;
        book.reveal(id, directionOf[id], saltOf[id]);
    }

    function moveTick(uint256 market, int24 tick) external {
        tick = int24(bound(tick, -500, 500));
        pools[market % 2].setTick(tick);
    }

    function warp(uint256 secs) external {
        secs = bound(secs, 1, 2 hours);
        vm.warp(vm.getBlockTimestamp() + secs);
    }

    function forgetHistory(uint256 market, uint256 secsAgo) external {
        secsAgo = bound(secsAgo, 0, 1 hours);
        pools[market % 2].setOldest(uint32(vm.getBlockTimestamp() - secsAgo));
    }

    function anchor(uint256 pick) external {
        uint256 id = _find(pick, FOR_ANCHOR);
        if (id == 0) return;
        try book.anchorStart(id) {} catch {}
    }

    function resolve(uint256 pick) external {
        uint256 id = _find(pick, FOR_RESOLVE);
        if (id == 0) return;
        book.resolve(id);
        resolutions++;
        JinjjaBook.Outcome o = book.getSignal(id).outcome;
        if (o == JinjjaBook.Outcome.Right) rights++;
        else if (o == JinjjaBook.Outcome.Wrong) wrongs++;
        else voids++;
    }

    function refund(uint256 pick, uint256 idxSeed) external {
        uint256 id = _find(pick, FOR_REFUND);
        if (id == 0) return;
        (uint256 idx, JinjjaBook.Sale memory sale) = _pendingSale(id, idxSeed);
        bytes32 ref = keccak256(abi.encode("refund", ++nonce));
        bytes32 digest = book.refundDigest(id, idx, ref, bytes32(0), sale.amount);
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(attestorPk, digest);
        book.recordRefund(id, idx, ref, bytes32(0), sale.amount, abi.encodePacked(r, sg, v));
        refunds++;
    }

    function slash(uint256 pick, uint256 idxSeed) external {
        uint256 id = _find(pick, FOR_SLASH);
        if (id == 0) return;
        (uint256 idx, JinjjaBook.Sale memory sale) = _pendingSale(id, idxSeed);
        JinjjaBook.Signal memory s = book.getSignal(id);

        JinjjaBook.Seller memory before = book.getSeller(s.sellerId);
        uint256 buyerBefore = usdt.balanceOf(sale.buyer);
        book.slash(id, idx);
        uint256 paid = usdt.balanceOf(sale.buyer) - buyerBefore;
        JinjjaBook.Seller memory afterS = book.getSeller(s.sellerId);

        uint256 cover = uint256(s.price) * 125 / 100;
        if (paid > cover) slashExceededCover = true;
        if (before.bond - afterS.bond != paid || before.locked - afterS.locked != paid) slashMismatch = true;
        slashes++;
    }

    // ------------------------------------------------------------------ expected state

    /// @notice Bond the seller's open calls and unsettled sales should hold, recomputed from signal state.
    function expectedLocked(uint256 sellerId) external view returns (uint256 total) {
        for (uint256 i; i < signalIds.length; ++i) {
            JinjjaBook.Signal memory s = book.getSignal(signalIds[i]);
            if (s.sellerId != sellerId) continue;
            uint256 cover = uint256(s.price) * 125 / 100;
            if (s.outcome == JinjjaBook.Outcome.Open) total += cover * s.maxSales;
            else if (s.outcome == JinjjaBook.Outcome.Wrong) total += cover * (s.sales - s.settled);
        }
    }
}
