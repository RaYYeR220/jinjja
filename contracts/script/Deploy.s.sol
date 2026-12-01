// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {JinjjaBook} from "../src/JinjjaBook.sol";
import {JinjjaVault} from "../src/JinjjaVault.sol";
import {JinjjaVaultFactory} from "../src/JinjjaVaultFactory.sol";
import {ISwapRouter02} from "../src/interfaces/ISwapRouter02.sol";
import {IUniswapV3PoolLike} from "../src/interfaces/IUniswapV3PoolLike.sol";

/// @notice Deploys JinjjaBook with the three HSKSwap markets, JinjjaVaultFactory and one demo vault.
/// Env: ATTESTOR, OWNER, AGENT (required); RENOUNCE=true to renounce book ownership after adding markets.
/// Ownership goes to OWNER through Ownable2Step (OWNER must call acceptOwnership) unless OWNER is the
/// broadcaster. Writes deployments/<chainId>.json on broadcast.
contract Deploy is Script {
    address constant USDT = 0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029;
    address constant WHSK = 0xB210D2120d57b758EE163cFfb43e73728c471Cf1;
    address constant WETH = 0xefd4bC9afD210517803f293ABABd701CaeeCdfd0;
    address constant WBTC = 0x6119CA49a79f5825C8B345F8d7aC36B272565b14;
    address constant POOL_WHSK = 0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC;
    address constant POOL_WETH = 0xb92b79ed6b370D5cFee2E14B1D0983C258304C16;
    address constant POOL_WBTC = 0xd9EA2cE468957Ba49cCC38C4758Ed6ecD561449A;
    address constant ROUTER = 0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3;
    uint24 constant FEE = 3000;
    uint32 constant TWAP_WINDOW = 300;

    function run() external returns (JinjjaBook book, JinjjaVaultFactory factory, JinjjaVault vault) {
        address attestor = vm.envAddress("ATTESTOR");
        address owner = vm.envAddress("OWNER");
        address agent = vm.envAddress("AGENT");
        bool renounce = vm.envOr("RENOUNCE", false);
        require(USDT.code.length > 0 && ROUTER.code.length > 0, "HSKSwap contracts not found on this chain");

        address[3] memory bases = [WHSK, WETH, WBTC];
        address[3] memory pools = [POOL_WHSK, POOL_WETH, POOL_WBTC];
        bool[3] memory baseIsToken0;
        for (uint256 i; i < 3; ++i) {
            baseIsToken0[i] = _orientation(pools[i], bases[i]);
        }

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        book = new JinjjaBook(IERC20(USDT), attestor, deployer);
        for (uint256 i; i < 3; ++i) {
            book.addMarket(pools[i], baseIsToken0[i], TWAP_WINDOW);
        }
        if (renounce) book.renounceOwnership();
        else if (owner != deployer) book.transferOwnership(owner);

        factory = new JinjjaVaultFactory(IERC20(USDT), ISwapRouter02(ROUTER));
        JinjjaVault.Asset[] memory assets = new JinjjaVault.Asset[](3);
        for (uint256 i; i < 3; ++i) {
            assets[i] =
                JinjjaVault.Asset({token: bases[i], pool: pools[i], fee: FEE, baseIsToken0: baseIsToken0[i]});
        }
        vault = factory.create(agent, _demoCaps(), assets);
        if (owner != deployer) vault.transferOwnership(owner);
        vm.stopBroadcast();

        console.log("JinjjaBook          ", address(book));
        console.log("JinjjaVaultFactory  ", address(factory));
        console.log("JinjjaVault (demo)  ", address(vault));

        if (
            vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)
                || vm.isContext(VmSafe.ForgeContext.ScriptResume)
        ) {
            _write(book, factory, vault, attestor, owner, agent, renounce, pools);
        }
    }

    /// @dev Conservative limits for the demo vault: 1 USDT per trade, at most 60% of NAV in assets,
    /// 10% daily loss breaker, one trade per minute, 1% max deviation from TWAP, 5% stop-loss.
    function _demoCaps() internal pure returns (JinjjaVault.HardCaps memory) {
        return JinjjaVault.HardCaps({
            maxTradeUsd: 1e6,
            maxExposureBps: 6000,
            maxDailyLossBps: 1000,
            minSecondsBetweenTrades: 60,
            maxSlippageBps: 100,
            stopLossBps: 500
        });
    }

    function _orientation(address pool, address base) internal view returns (bool baseIsToken0) {
        address t0 = IUniswapV3PoolLike(pool).token0();
        address t1 = IUniswapV3PoolLike(pool).token1();
        require(IUniswapV3PoolLike(pool).fee() == FEE, "unexpected pool fee");
        if (t0 == base && t1 == USDT) return true;
        if (t1 == base && t0 == USDT) return false;
        revert("pool does not pair base with USDT");
    }

    function _write(
        JinjjaBook book,
        JinjjaVaultFactory factory,
        JinjjaVault vault,
        address attestor,
        address owner,
        address agent,
        bool renounce,
        address[3] memory pools
    ) internal {
        address[] memory marketPools = new address[](3);
        for (uint256 i; i < 3; ++i) {
            marketPools[i] = pools[i];
        }
        string memory o = "deployment";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeUint(o, "deployBlock", block.number);
        vm.serializeAddress(o, "JinjjaBook", address(book));
        vm.serializeAddress(o, "JinjjaVaultFactory", address(factory));
        vm.serializeAddress(o, "demoVault", address(vault));
        vm.serializeAddress(o, "attestor", attestor);
        vm.serializeAddress(o, "owner", owner);
        vm.serializeAddress(o, "agent", agent);
        vm.serializeBool(o, "bookOwnershipRenounced", renounce);
        vm.serializeAddress(o, "usdt", USDT);
        vm.serializeAddress(o, "swapRouter02", ROUTER);
        string memory json = vm.serializeAddress(o, "marketPools", marketPools);
        string memory path =
            string.concat(vm.projectRoot(), "/deployments/", vm.toString(block.chainid), ".json");
        vm.writeJson(json, path);
        console.log("wrote", path);
    }
}
