// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Script, console2} from "forge-std/Script.sol";
import {RitualMicroTap} from "../src/RitualMicroTap.sol";

contract DeployRitualMicroTap is Script {
    function run() external returns (RitualMicroTap deployed) {
        uint256 deployerPrivateKey = vm.envUint("PRIVATE_KEY");

        vm.startBroadcast(deployerPrivateKey);
        deployed = new RitualMicroTap();
        vm.stopBroadcast();

        console2.log("RitualMicroTap deployed to:", address(deployed));
        console2.log("Chain ID:", block.chainid);
    }
}
