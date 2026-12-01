// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {JinjjaVault} from "../src/JinjjaVault.sol";
import {JinjjaVaultFactory} from "../src/JinjjaVaultFactory.sol";
import {ISwapRouter02} from "../src/interfaces/ISwapRouter02.sol";
import {VaultBase} from "./VaultBase.sol";

contract JinjjaVaultFactoryTest is VaultBase {
    JinjjaVaultFactory internal factory;

    function setUp() public override {
        super.setUp();
        factory = new JinjjaVaultFactory(IERC20(address(usdt)), ISwapRouter02(address(router)));
    }

    function test_create_deploysVaultOwnedByCaller() public {
        address user = makeAddr("user");
        vm.recordLogs();
        vm.prank(user);
        JinjjaVault v = factory.create(agent, _caps(), _assets());

        assertEq(v.owner(), user);
        assertEq(v.agent(), agent);
        assertEq(address(v.usdt()), address(usdt));
        assertEq(address(v.router()), address(router));
        assertEq(v.assetCount(), 2);
        assertTrue(factory.isVault(address(v)));
        assertFalse(factory.isVault(address(vault)));
    }

    function test_create_emitsVaultCreated() public {
        address user = makeAddr("user");
        address predicted = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        vm.expectEmit(address(factory));
        emit JinjjaVaultFactory.VaultCreated(user, predicted, agent);
        vm.prank(user);
        factory.create(agent, _caps(), _assets());
    }

    function test_create_bubblesValidation() public {
        JinjjaVault.HardCaps memory c = _caps();
        c.maxTradeUsd = 0;
        vm.expectRevert(JinjjaVault.InvalidCaps.selector);
        factory.create(agent, c, _assets());
    }
}
