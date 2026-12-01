// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ISwapRouter02} from "./interfaces/ISwapRouter02.sol";
import {JinjjaVault} from "./JinjjaVault.sol";

/// @title JinjjaVaultFactory
/// @notice Deploys JinjjaVaults owned by their caller, all on the same USDT and router.
contract JinjjaVaultFactory {
    IERC20 public immutable usdt;
    ISwapRouter02 public immutable router;

    /// @notice True for every vault deployed by this factory.
    mapping(address vault => bool) public isVault;

    event VaultCreated(address indexed owner, address indexed vault, address indexed agent);

    constructor(IERC20 usdt_, ISwapRouter02 router_) {
        usdt = usdt_;
        router = router_;
    }

    /// @notice Deploys a vault owned by the caller.
    /// @param agent Trading key of the new vault.
    /// @param caps Immutable hard caps (and initial risk parameters).
    /// @param assets Tradable assets; see JinjjaVault's constructor.
    /// @return vault The new vault.
    function create(address agent, JinjjaVault.HardCaps calldata caps, JinjjaVault.Asset[] calldata assets)
        external
        returns (JinjjaVault vault)
    {
        vault = new JinjjaVault(msg.sender, agent, usdt, router, caps, assets);
        isVault[address(vault)] = true;
        emit VaultCreated(msg.sender, address(vault), agent);
    }
}
