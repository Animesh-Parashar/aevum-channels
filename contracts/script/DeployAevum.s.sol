// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {x402BatchSettlement} from "../src/x402BatchSettlement.sol";
import {ERC3009DepositCollector} from "../src/periphery/ERC3009DepositCollector.sol";

/// @notice Deploys the Shanghai build of x402BatchSettlement and its ERC-3009 deposit collector through the
///         deterministic CREATE2 deployer (0x4e59b44847b379578588920cA78FbF26c0B4956C, present on Aevum).
///         Addresses depend on the Shanghai init code and SALT, so they differ from upstream's canonical ones.
///
///   forge script script/DeployAevum.s.sol --rpc-url https://rpc-test.qday.info \
///       --account <keystore-name> --broadcast --legacy
contract DeployAevum is Script {
    bytes32 constant SALT = keccak256("aevum-channels/x402-batch-settlement/v1");

    function run() external returns (x402BatchSettlement settlement, ERC3009DepositCollector collector) {
        vm.startBroadcast();
        settlement = new x402BatchSettlement{salt: SALT}();
        collector = new ERC3009DepositCollector{salt: SALT}(address(settlement));
        vm.stopBroadcast();
        console2.log("x402BatchSettlement     ", address(settlement));
        console2.log("ERC3009DepositCollector ", address(collector));
    }
}
