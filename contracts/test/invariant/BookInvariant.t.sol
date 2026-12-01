// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {JinjjaBook} from "../../src/JinjjaBook.sol";
import {MockERC20} from "../mocks/MockERC20.sol";
import {MockV3Pool} from "../mocks/MockV3Pool.sol";
import {BookHandler} from "./BookHandler.sol";

/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 250
contract BookInvariantTest is Test {
    JinjjaBook internal book;
    MockERC20 internal usdt;
    BookHandler internal handler;

    function setUp() public {
        vm.warp(1_800_000_000);
        uint256 attestorPk = 0xA77E57;
        usdt = new MockERC20("Tether USD", "USDT", 6);
        MockERC20 base = new MockERC20("Wrapped HSK", "WHSK", 18);
        MockV3Pool p0 = new MockV3Pool(address(base), address(usdt), 3000, 0);
        MockV3Pool p1 = new MockV3Pool(address(usdt), address(base), 3000, 0);
        book = new JinjjaBook(IERC20(address(usdt)), vm.addr(attestorPk), address(this));
        book.addMarket(address(p0), true, 300);
        book.addMarket(address(p1), false, 300);
        handler = new BookHandler(book, usdt, p0, p1, attestorPk);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](13);
        selectors[0] = BookHandler.deposit.selector;
        selectors[1] = BookHandler.withdraw.selector;
        selectors[2] = BookHandler.commit.selector;
        selectors[3] = BookHandler.recordSale.selector;
        selectors[4] = BookHandler.recordSale.selector;
        selectors[5] = BookHandler.reveal.selector;
        selectors[6] = BookHandler.moveTick.selector;
        selectors[7] = BookHandler.warp.selector;
        selectors[8] = BookHandler.resolve.selector;
        selectors[9] = BookHandler.refund.selector;
        selectors[10] = BookHandler.slash.selector;
        selectors[11] = BookHandler.anchor.selector;
        selectors[12] = BookHandler.forgetHistory.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function invariant_lockedNeverExceedsBond() public view {
        for (uint256 id = 1; id <= book.sellerCount(); ++id) {
            JinjjaBook.Seller memory s = book.getSeller(id);
            assertLe(s.locked, s.bond);
        }
    }

    function invariant_balanceEqualsSumOfBonds() public view {
        uint256 sum;
        for (uint256 id = 1; id <= book.sellerCount(); ++id) {
            sum += book.getSeller(id).bond;
        }
        assertEq(usdt.balanceOf(address(book)), sum);
    }

    function invariant_lockedMatchesOutstandingReservations() public view {
        for (uint256 id = 1; id <= book.sellerCount(); ++id) {
            assertEq(book.getSeller(id).locked, handler.expectedLocked(id));
        }
    }

    function invariant_slashNeverExceedsSaleLock() public view {
        assertFalse(handler.slashExceededCover());
        assertFalse(handler.slashMismatch());
    }

    function invariant_settledNeverExceedsSales() public view {
        for (uint256 i; i < handler.signalCount(); ++i) {
            JinjjaBook.Signal memory s = book.getSignal(handler.signalIds(i));
            assertLe(s.settled, s.sales);
            assertLe(s.sales, s.maxSales);
        }
    }

    function afterInvariant() external view {
        console.log("signals", handler.signalCount(), "sales", handler.sales());
        console.log("resolutions", handler.resolutions(), "refunds", handler.refunds());
        console.log("slashes", handler.slashes());
        console.log("right/wrong/void", handler.rights(), handler.wrongs(), handler.voids());
    }
}
