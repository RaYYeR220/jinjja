// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IUniswapV3PoolLike} from "./interfaces/IUniswapV3PoolLike.sol";
import {TwapMath} from "./libraries/TwapMath.sol";

/// @title JinjjaBook
/// @notice A book of bonded trading calls. A seller commits the hash of a directional call on a market before
/// selling it, sales paid off-chain are recorded from attested receipts, and the call is judged by the market
/// pool's own time-weighted average tick. A wrong call owes every buyer a refund; a refund not attested within
/// the refund window can be taken from the seller's bond by anyone, paid to the buyer.
/// @dev Bond accounting: every sale slot of an open call reserves `cover(price) = price * 125 / 100` of the
/// seller's bond. Resolution releases the slots that no longer back anything; each sale of a wrong call keeps
/// its reservation until it is refunded (released) or slashed (paid out).
contract JinjjaBook is Ownable2Step, EIP712 {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ types

    enum Outcome {
        Open,
        Right,
        Wrong,
        Void
    }

    enum SaleState {
        None,
        Paid,
        Refunded,
        Slashed
    }

    struct Market {
        address pool;
        bool baseIsToken0;
        uint32 twapWindow;
    }

    struct Stats {
        uint32 calls;
        uint32 sold;
        uint32 right;
        uint32 wrong;
        uint32 voided;
        uint32 refunded;
        uint32 refundedOnTime;
        uint32 slashed;
    }

    struct Seller {
        address operator;
        address payout;
        uint128 bond;
        uint128 locked;
        Stats stats;
        string agentURI;
    }

    struct Signal {
        uint64 sellerId;
        uint40 committedAt;
        uint40 saleEnd;
        uint40 resolveAt;
        uint8 marketId;
        Outcome outcome;
        int8 direction;
        uint16 thresholdBps;
        uint16 maxSales;
        uint16 sales;
        uint96 price;
        uint40 refundDeadline;
        uint16 settled;
        int24 startTick;
        int24 endTick;
        bool anchored;
        bytes32 commitHash;
    }

    struct Sale {
        address buyer;
        uint88 amount;
        SaleState state;
    }

    // ------------------------------------------------------------------ constants

    uint32 public constant MIN_SALE_WINDOW = 60;
    uint32 public constant MAX_SALE_WINDOW = 30 minutes;
    uint32 public constant MIN_HORIZON = 10 minutes;
    uint32 public constant MAX_HORIZON = 6 hours;
    uint16 public constant MAX_THRESHOLD_BPS = 2000;
    uint16 public constant MAX_SALES = 50;
    uint32 public constant REFUND_WINDOW = 30 minutes;
    uint32 public constant MIN_TWAP_WINDOW = 60;
    /// @dev Not above MIN_HORIZON, so the start and end windows never overlap.
    uint32 public constant MAX_TWAP_WINDOW = 10 minutes;

    bytes32 public constant SALE_TYPEHASH = keccak256(
        "Sale(uint256 signalId,address buyer,bytes32 paymentRef,bytes32 hspTxHash,uint64 paymentChainId,uint256 amount,uint64 paidAt)"
    );
    bytes32 public constant REFUND_TYPEHASH = keccak256(
        "Refund(uint256 signalId,uint256 saleIndex,bytes32 refundRef,bytes32 hspTxHash,uint256 amount)"
    );

    // ------------------------------------------------------------------ storage

    /// @notice Token bonds are posted and slashes are paid in (USDT on HSK Chain).
    IERC20 public immutable bondToken;
    /// @notice Signer of Sale and Refund receipts for payments made through the HSP gateway.
    address public immutable attestor;

    Market[] internal _markets;

    uint256 public sellerCount;
    uint256 public signalCount;

    mapping(address operator => uint256 sellerId) public sellerIdOf;
    mapping(uint256 sellerId => Seller) internal _sellers;
    mapping(uint256 signalId => Signal) internal _signals;
    mapping(uint256 signalId => mapping(uint256 saleIndex => Sale)) internal _sales;
    mapping(uint256 sellerId => mapping(uint8 marketId => uint256 signalId)) internal _slot;

    mapping(bytes32 paymentRef => bool) public paymentRefUsed;
    mapping(bytes32 refundRef => bool) public refundRefUsed;
    /// @dev Per seller: the preimage binds the operator, so a hash copied by another seller can never be revealed
    /// and must not be able to block the original commit.
    mapping(uint256 sellerId => mapping(bytes32 commitHash => bool)) public commitHashUsed;

    // ------------------------------------------------------------------ events

    event MarketAdded(uint8 indexed marketId, address indexed pool, bool baseIsToken0, uint32 twapWindow);
    event SellerRegistered(
        uint256 indexed sellerId, address indexed operator, address payout, string agentURI
    );
    event PayoutSet(uint256 indexed sellerId, address payout);
    event AgentURISet(uint256 indexed sellerId, string agentURI);
    event BondDeposited(uint256 indexed sellerId, uint256 amount, uint256 bond);
    event BondWithdrawn(uint256 indexed sellerId, uint256 amount, uint256 bond);
    event Committed(
        uint256 indexed signalId,
        uint256 indexed sellerId,
        uint8 indexed marketId,
        bytes32 commitHash,
        uint64 saleEnd,
        uint64 resolveAt,
        uint16 thresholdBps,
        uint96 price,
        uint16 maxSales
    );
    event SaleRecorded(
        uint256 indexed signalId,
        uint256 indexed sellerId,
        address indexed buyer,
        uint256 saleIndex,
        bytes32 paymentRef,
        bytes32 hspTxHash,
        uint64 paymentChainId,
        uint256 amount,
        uint64 paidAt
    );
    event Revealed(uint256 indexed signalId, int8 direction, bytes32 salt);
    event StartAnchored(uint256 indexed signalId, int24 startTick);
    event Resolved(
        uint256 indexed signalId,
        uint256 indexed sellerId,
        Outcome outcome,
        int24 startTick,
        int24 endTick,
        uint64 refundDeadline
    );
    event RefundRecorded(
        uint256 indexed signalId,
        uint256 indexed sellerId,
        uint256 saleIndex,
        bytes32 refundRef,
        bytes32 hspTxHash,
        uint256 amount,
        bool onTime
    );
    event Slashed(
        uint256 indexed signalId,
        uint256 indexed sellerId,
        address indexed buyer,
        uint256 saleIndex,
        uint256 amount
    );
    event SignalClosed(uint256 indexed signalId, uint256 indexed sellerId);

    // ------------------------------------------------------------------ errors

    error ZeroAddress();
    error InvalidTwapWindow();
    error TooManyMarkets();
    error UnknownMarket();
    error AlreadyRegistered();
    error NotRegistered();
    error InsufficientFreeBond();
    error InvalidSaleWindow();
    error InvalidHorizon();
    error InvalidThreshold();
    error InvalidMaxSales();
    error InvalidPrice();
    error SlotBusy(uint256 openSignalId);
    error CommitReused();
    error UnknownSignal();
    error NotOpen();
    error PaidOutsideWindow();
    error Underpaid();
    error SoldOut();
    error PaymentRefUsed();
    error BadSignature();
    error InvalidDirection();
    error AlreadyRevealed();
    error BadReveal();
    error TooEarly();
    error AlreadyAnchored();
    error ObserveFailed();
    error NotWrong();
    error SaleNotPending();
    error RefundTooSmall();
    error RefundRefUsed();
    error RefundWindowOpen();

    // ------------------------------------------------------------------ construction

    /// @param bondToken_ Token used for bonds and slash payouts.
    /// @param attestor_ Signer of Sale and Refund receipts.
    /// @param owner_ Account allowed to add markets until ownership is renounced.
    constructor(IERC20 bondToken_, address attestor_, address owner_) Ownable(owner_) EIP712("Jinjja", "1") {
        if (address(bondToken_) == address(0) || attestor_ == address(0)) revert ZeroAddress();
        bondToken = bondToken_;
        attestor = attestor_;
    }

    // ------------------------------------------------------------------ markets

    /// @notice Adds an immutable market judged by `pool`'s TWAP. Owner only.
    /// @param pool Uniswap V3 (HSKSwap) pool.
    /// @param baseIsToken0 True when the asset whose price is called is the pool's token0.
    /// @param twapWindow Seconds averaged at sale end and at resolution.
    /// @return marketId Index of the new market.
    function addMarket(address pool, bool baseIsToken0, uint32 twapWindow)
        external
        onlyOwner
        returns (uint8 marketId)
    {
        if (twapWindow < MIN_TWAP_WINDOW || twapWindow > MAX_TWAP_WINDOW) {
            revert InvalidTwapWindow();
        }
        if (_markets.length > type(uint8).max) revert TooManyMarkets();
        // Reverts for accounts without code or without the pool surface.
        IUniswapV3PoolLike(pool).token0();
        IUniswapV3PoolLike(pool).token1();
        marketId = uint8(_markets.length);
        _markets.push(Market(pool, baseIsToken0, twapWindow));
        emit MarketAdded(marketId, pool, baseIsToken0, twapWindow);
    }

    // ------------------------------------------------------------------ sellers

    /// @notice Registers the caller as the operator of a new seller.
    /// @param payout Address that receives payments for this seller's calls on the payment network.
    /// @param agentURI Pointer to the seller's agent card.
    /// @return sellerId The new seller id (starting at 1).
    function registerSeller(address payout, string calldata agentURI) external returns (uint256 sellerId) {
        if (sellerIdOf[msg.sender] != 0) revert AlreadyRegistered();
        if (payout == address(0)) revert ZeroAddress();
        sellerId = ++sellerCount;
        sellerIdOf[msg.sender] = sellerId;
        Seller storage s = _sellers[sellerId];
        s.operator = msg.sender;
        s.payout = payout;
        s.agentURI = agentURI;
        emit SellerRegistered(sellerId, msg.sender, payout, agentURI);
    }

    /// @notice Changes the caller's payout address.
    function setPayout(address payout) external {
        uint256 sellerId = _callerSeller();
        if (payout == address(0)) revert ZeroAddress();
        _sellers[sellerId].payout = payout;
        emit PayoutSet(sellerId, payout);
    }

    /// @notice Changes the caller's agent card pointer.
    function setAgentURI(string calldata agentURI) external {
        uint256 sellerId = _callerSeller();
        _sellers[sellerId].agentURI = agentURI;
        emit AgentURISet(sellerId, agentURI);
    }

    /// @notice Adds `amount` of the bond token to the caller's bond.
    function depositBond(uint256 amount) external {
        uint256 sellerId = _callerSeller();
        Seller storage s = _sellers[sellerId];
        uint128 bond = SafeCast.toUint128(uint256(s.bond) + amount);
        s.bond = bond;
        emit BondDeposited(sellerId, amount, bond);
        bondToken.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @notice Withdraws up to the caller's free bond (bond minus locked) to the caller.
    function withdrawBond(uint256 amount) external {
        uint256 sellerId = _callerSeller();
        Seller storage s = _sellers[sellerId];
        if (amount > s.bond - s.locked) revert InsufficientFreeBond();
        uint128 bond = s.bond - uint128(amount);
        s.bond = bond;
        emit BondWithdrawn(sellerId, amount, bond);
        bondToken.safeTransfer(msg.sender, amount);
    }

    // ------------------------------------------------------------------ calls

    /// @notice Commits a hidden call on `marketId` and reserves bond for every sale it may make.
    /// @param marketId Market the call is about.
    /// @param saleWindow Seconds after commit during which sales may be paid (60 s .. 30 min, and at least the
    /// market's TWAP window).
    /// @param horizon Seconds from sale end to resolution (10 min .. 6 h).
    /// @param thresholdBps Minimum TWAP move in ticks (~bps) in the called direction for a right call (1 .. 2000).
    /// @param price Price per sale in bond-token units.
    /// @param maxSales Maximum number of sales (1 .. 50).
    /// @param commitHash `hashCall(operator, marketId, direction, salt)`.
    /// @return signalId The new signal id (starting at 1).
    function commit(
        uint8 marketId,
        uint32 saleWindow,
        uint32 horizon,
        uint16 thresholdBps,
        uint96 price,
        uint16 maxSales,
        bytes32 commitHash
    ) external returns (uint256 signalId) {
        uint256 sellerId = _callerSeller();
        if (marketId >= _markets.length) revert UnknownMarket();
        // The sale window must cover the market's TWAP window, so the start TWAP holds only post-commit prices
        // and a lagging average cannot hand the call a move it did not predict.
        if (
            saleWindow < MIN_SALE_WINDOW || saleWindow > MAX_SALE_WINDOW
                || saleWindow < _markets[marketId].twapWindow
        ) revert InvalidSaleWindow();
        if (horizon < MIN_HORIZON || horizon > MAX_HORIZON) revert InvalidHorizon();
        if (thresholdBps == 0 || thresholdBps > MAX_THRESHOLD_BPS) revert InvalidThreshold();
        if (maxSales == 0 || maxSales > MAX_SALES) revert InvalidMaxSales();
        if (price == 0) revert InvalidPrice();

        uint256 prev = _slot[sellerId][marketId];
        if (prev != 0 && _isOpen(_signals[prev])) revert SlotBusy(prev);
        if (commitHashUsed[sellerId][commitHash]) revert CommitReused();
        commitHashUsed[sellerId][commitHash] = true;

        Seller storage s = _sellers[sellerId];
        uint256 lock = _cover(price) * maxSales;
        if (lock > s.bond - s.locked) revert InsufficientFreeBond();
        s.locked += uint128(lock);
        s.stats.calls++;

        signalId = ++signalCount;
        uint40 saleEnd = uint40(block.timestamp) + saleWindow;
        uint40 resolveAt = saleEnd + horizon;
        Signal storage sig = _signals[signalId];
        sig.sellerId = uint64(sellerId);
        sig.committedAt = uint40(block.timestamp);
        sig.saleEnd = saleEnd;
        sig.resolveAt = resolveAt;
        sig.marketId = marketId;
        sig.thresholdBps = thresholdBps;
        sig.maxSales = maxSales;
        sig.price = price;
        sig.commitHash = commitHash;
        _slot[sellerId][marketId] = signalId;

        emit Committed(
            signalId, sellerId, marketId, commitHash, saleEnd, resolveAt, thresholdBps, price, maxSales
        );
    }

    /// @notice Records a sale paid through the payment gateway, from a receipt signed by the attestor.
    /// Callable by anyone holding the receipt.
    /// @param signalId Signal that was bought.
    /// @param buyer Address on this chain that is owed a refund or slash payout if the call is wrong.
    /// @param paymentRef Gateway payment reference; each can be recorded once across the whole book.
    /// @param hspTxHash Payment transaction hash on the payment network.
    /// @param paymentChainId Chain id of the payment network.
    /// @param amount Amount paid, at least the signal price.
    /// @param paidAt Payment time; must fall within [committedAt, saleEnd].
    /// @param signature Attestor's EIP-712 signature over the Sale struct.
    /// @return saleIndex Index of the sale within the signal.
    function recordSale(
        uint256 signalId,
        address buyer,
        bytes32 paymentRef,
        bytes32 hspTxHash,
        uint64 paymentChainId,
        uint256 amount,
        uint64 paidAt,
        bytes calldata signature
    ) external returns (uint256 saleIndex) {
        Signal storage sig = _signal(signalId);
        if (sig.outcome != Outcome.Open) revert NotOpen();
        if (buyer == address(0)) revert ZeroAddress();
        if (paidAt < sig.committedAt || paidAt > sig.saleEnd) revert PaidOutsideWindow();
        if (amount < sig.price) revert Underpaid();
        if (sig.sales >= sig.maxSales) revert SoldOut();
        if (paymentRefUsed[paymentRef]) revert PaymentRefUsed();
        bytes32 digest = saleDigest(signalId, buyer, paymentRef, hspTxHash, paymentChainId, amount, paidAt);
        if (!SignatureChecker.isValidSignatureNow(attestor, digest, signature)) revert BadSignature();

        paymentRefUsed[paymentRef] = true;
        saleIndex = sig.sales;
        sig.sales = uint16(saleIndex + 1);
        _sales[signalId][saleIndex] = Sale(buyer, SafeCast.toUint88(amount), SaleState.Paid);
        uint256 sellerId = sig.sellerId;
        _sellers[sellerId].stats.sold++;

        emit SaleRecorded(
            signalId, sellerId, buyer, saleIndex, paymentRef, hspTxHash, paymentChainId, amount, paidAt
        );
    }

    /// @notice Reveals a committed call. Callable by anyone holding the preimage, until resolution.
    /// @param direction +1 for price up, -1 for price down (base asset priced in the quote asset).
    function reveal(uint256 signalId, int8 direction, bytes32 salt) external {
        Signal storage sig = _signal(signalId);
        if (sig.outcome != Outcome.Open) revert NotOpen();
        if (direction != 1 && direction != -1) revert InvalidDirection();
        if (sig.direction != 0) revert AlreadyRevealed();
        if (hashCall(_sellers[sig.sellerId].operator, sig.marketId, direction, salt) != sig.commitHash) {
            revert BadReveal();
        }
        sig.direction = direction;
        emit Revealed(signalId, direction, salt);
    }

    /// @notice Stores the sale-end TWAP tick ahead of resolution, so the outcome no longer depends on the pool
    /// still holding observations from before sale end when `resolve` runs. Callable by anyone after sale end.
    function anchorStart(uint256 signalId) external {
        Signal storage sig = _signal(signalId);
        if (sig.outcome != Outcome.Open) revert NotOpen();
        if (sig.anchored) revert AlreadyAnchored();
        if (block.timestamp < sig.saleEnd) revert TooEarly();
        Market memory m = _markets[sig.marketId];
        uint32[] memory ago = new uint32[](2);
        ago[0] = uint32(block.timestamp - sig.saleEnd) + m.twapWindow;
        ago[1] = uint32(block.timestamp - sig.saleEnd);
        (int56[] memory cum,) = IUniswapV3PoolLike(m.pool).observe(ago);
        int24 startTick = _orient(TwapMath.meanTick(cum[1] - cum[0], m.twapWindow), m.baseIsToken0);
        sig.startTick = startTick;
        sig.anchored = true;
        emit StartAnchored(signalId, startTick);
    }

    /// @notice Judges a call once `resolveAt` has passed. Callable by anyone.
    /// @dev Right iff revealed and direction * (endTick - startTick) >= thresholdBps. Unrevealed calls are wrong.
    /// If the pool can no longer serve the windows the call is void.
    function resolve(uint256 signalId) external {
        Signal storage sig = _signal(signalId);
        if (sig.outcome != Outcome.Open) revert NotOpen();
        if (block.timestamp < sig.resolveAt) revert TooEarly();

        (bool measured, int24 startTick, int24 endTick) = _measure(sig);
        Outcome outcome;
        if (!measured) {
            outcome = Outcome.Void;
        } else if (
            sig.direction != 0
                && int256(sig.direction) * (int256(endTick) - int256(startTick))
                    >= int256(uint256(sig.thresholdBps))
        ) {
            outcome = Outcome.Right;
        } else {
            outcome = Outcome.Wrong;
        }

        uint256 sellerId = sig.sellerId;
        Seller storage s = _sellers[sellerId];
        uint256 cover = _cover(sig.price);
        uint40 deadline;
        if (outcome == Outcome.Wrong) {
            s.locked -= uint128(cover * (sig.maxSales - sig.sales));
            s.stats.wrong++;
            deadline = uint40(block.timestamp) + REFUND_WINDOW;
            sig.refundDeadline = deadline;
        } else {
            s.locked -= uint128(cover * sig.maxSales);
            if (outcome == Outcome.Right) s.stats.right++;
            else s.stats.voided++;
        }
        sig.outcome = outcome;
        sig.startTick = startTick;
        sig.endTick = endTick;

        emit Resolved(signalId, sellerId, outcome, startTick, endTick, deadline);
        if (!_isOpen(sig)) emit SignalClosed(signalId, sellerId);
    }

    /// @notice Records that the seller refunded a sale of a wrong call through the payment gateway, from a
    /// receipt signed by the attestor. Accepted after the refund deadline as long as the sale was not slashed.
    /// @param amount Amount refunded; at least the amount the buyer paid.
    function recordRefund(
        uint256 signalId,
        uint256 saleIndex,
        bytes32 refundRef,
        bytes32 hspTxHash,
        uint256 amount,
        bytes calldata signature
    ) external {
        Signal storage sig = _signal(signalId);
        if (sig.outcome != Outcome.Wrong) revert NotWrong();
        Sale storage sale = _sales[signalId][saleIndex];
        if (sale.state != SaleState.Paid) revert SaleNotPending();
        if (amount < sale.amount) revert RefundTooSmall();
        if (refundRefUsed[refundRef]) revert RefundRefUsed();
        bytes32 digest = refundDigest(signalId, saleIndex, refundRef, hspTxHash, amount);
        if (!SignatureChecker.isValidSignatureNow(attestor, digest, signature)) revert BadSignature();

        refundRefUsed[refundRef] = true;
        sale.state = SaleState.Refunded;
        bool onTime = block.timestamp <= sig.refundDeadline;
        uint256 sellerId = sig.sellerId;
        Seller storage s = _sellers[sellerId];
        s.locked -= uint128(_cover(sig.price));
        s.stats.refunded++;
        if (onTime) s.stats.refundedOnTime++;
        sig.settled++;

        emit RefundRecorded(signalId, sellerId, saleIndex, refundRef, hspTxHash, amount, onTime);
        if (sig.settled == sig.sales) emit SignalClosed(signalId, sellerId);
    }

    /// @notice Pays an unrefunded buyer of a wrong call from the seller's bond once the refund window has
    /// closed. Callable by anyone. Pays the sale's reserved cover, `price * 125 / 100`.
    function slash(uint256 signalId, uint256 saleIndex) external {
        Signal storage sig = _signal(signalId);
        if (sig.outcome != Outcome.Wrong) revert NotWrong();
        Sale storage sale = _sales[signalId][saleIndex];
        if (sale.state != SaleState.Paid) revert SaleNotPending();
        if (block.timestamp <= sig.refundDeadline) revert RefundWindowOpen();

        sale.state = SaleState.Slashed;
        uint256 amount = _cover(sig.price);
        uint256 sellerId = sig.sellerId;
        Seller storage s = _sellers[sellerId];
        s.bond -= uint128(amount);
        s.locked -= uint128(amount);
        s.stats.slashed++;
        sig.settled++;
        address buyer = sale.buyer;

        emit Slashed(signalId, sellerId, buyer, saleIndex, amount);
        if (sig.settled == sig.sales) emit SignalClosed(signalId, sellerId);
        bondToken.safeTransfer(buyer, amount);
    }

    // ------------------------------------------------------------------ views

    /// @notice The commitment for a call: keccak256(abi.encode(chainid, book, operator, marketId, direction, salt)).
    function hashCall(address operator, uint8 marketId, int8 direction, bytes32 salt)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(block.chainid, address(this), operator, marketId, direction, salt));
    }

    /// @notice EIP-712 digest of a Sale receipt.
    function saleDigest(
        uint256 signalId,
        address buyer,
        bytes32 paymentRef,
        bytes32 hspTxHash,
        uint64 paymentChainId,
        uint256 amount,
        uint64 paidAt
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    SALE_TYPEHASH, signalId, buyer, paymentRef, hspTxHash, paymentChainId, amount, paidAt
                )
            )
        );
    }

    /// @notice EIP-712 digest of a Refund receipt.
    function refundDigest(
        uint256 signalId,
        uint256 saleIndex,
        bytes32 refundRef,
        bytes32 hspTxHash,
        uint256 amount
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(REFUND_TYPEHASH, signalId, saleIndex, refundRef, hspTxHash, amount))
        );
    }

    /// @notice Number of markets added so far.
    function marketCount() external view returns (uint256) {
        return _markets.length;
    }

    /// @notice Market `marketId`.
    function getMarket(uint8 marketId) external view returns (Market memory) {
        if (marketId >= _markets.length) revert UnknownMarket();
        return _markets[marketId];
    }

    /// @notice Seller `sellerId` (zeroed struct for unknown ids).
    function getSeller(uint256 sellerId) external view returns (Seller memory) {
        return _sellers[sellerId];
    }

    /// @notice Signal `signalId` (zeroed struct for unknown ids).
    function getSignal(uint256 signalId) external view returns (Signal memory) {
        return _signals[signalId];
    }

    /// @notice Sale `saleIndex` of signal `signalId`.
    function getSale(uint256 signalId, uint256 saleIndex) external view returns (Sale memory) {
        return _sales[signalId][saleIndex];
    }

    /// @notice Bond not reserved by open calls or unsettled sales.
    function freeBond(uint256 sellerId) external view returns (uint256) {
        Seller storage s = _sellers[sellerId];
        return s.bond - s.locked;
    }

    /// @notice True while the signal is unresolved, or wrong with sales not yet refunded or slashed.
    function isOpen(uint256 signalId) external view returns (bool) {
        Signal storage sig = _signals[signalId];
        return sig.sellerId != 0 && _isOpen(sig);
    }

    /// @notice The signal currently holding the (seller, market) slot, or 0 if the slot is free.
    function openSignal(uint256 sellerId, uint8 marketId) external view returns (uint256) {
        uint256 id = _slot[sellerId][marketId];
        return id != 0 && _isOpen(_signals[id]) ? id : 0;
    }

    // ------------------------------------------------------------------ internals

    function _callerSeller() internal view returns (uint256 sellerId) {
        sellerId = sellerIdOf[msg.sender];
        if (sellerId == 0) revert NotRegistered();
    }

    function _signal(uint256 signalId) internal view returns (Signal storage sig) {
        sig = _signals[signalId];
        if (sig.sellerId == 0) revert UnknownSignal();
    }

    function _isOpen(Signal storage sig) internal view returns (bool) {
        Outcome o = sig.outcome;
        return o == Outcome.Open || (o == Outcome.Wrong && sig.settled < sig.sales);
    }

    function _cover(uint256 price) internal pure returns (uint256) {
        return price * 125 / 100;
    }

    function _orient(int24 tick, bool baseIsToken0) internal pure returns (int24) {
        return baseIsToken0 ? tick : -tick;
    }

    /// @dev Reads both windows from one observe() call, or only the end window when the start is anchored.
    /// A revert with a reason (e.g. "OLD") means the history is gone and the call is void; a revert without
    /// returndata is treated as a failed call (such as running out of gas) and bubbles up instead.
    function _measure(Signal storage sig) internal view returns (bool ok, int24 startTick, int24 endTick) {
        Market memory m = _markets[sig.marketId];
        uint32 w = m.twapWindow;
        uint32 sinceEnd = uint32(block.timestamp - sig.resolveAt);
        uint32[] memory ago;
        if (sig.anchored) {
            ago = new uint32[](2);
            ago[0] = sinceEnd + w;
            ago[1] = sinceEnd;
        } else {
            uint32 sinceSale = uint32(block.timestamp - sig.saleEnd);
            ago = new uint32[](4);
            ago[0] = sinceSale + w;
            ago[1] = sinceSale;
            ago[2] = sinceEnd + w;
            ago[3] = sinceEnd;
        }
        try IUniswapV3PoolLike(m.pool).observe(ago) returns (int56[] memory cum, uint160[] memory) {
            if (sig.anchored) {
                startTick = sig.startTick;
                endTick = _orient(TwapMath.meanTick(cum[1] - cum[0], w), m.baseIsToken0);
            } else {
                startTick = _orient(TwapMath.meanTick(cum[1] - cum[0], w), m.baseIsToken0);
                endTick = _orient(TwapMath.meanTick(cum[3] - cum[2], w), m.baseIsToken0);
            }
            ok = true;
        } catch (bytes memory reason) {
            if (reason.length == 0) revert ObserveFailed();
            if (sig.anchored) startTick = sig.startTick;
        }
    }
}
