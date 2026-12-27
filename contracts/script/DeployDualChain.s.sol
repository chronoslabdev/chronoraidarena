// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../src/ArenaVault.sol";
import "../src/RelicItems.sol";

interface VmMinimal {
    function envAddress(string calldata name) external view returns (address);
    function envOr(string calldata name, uint256 defaultValue) external view returns (uint256);
    function envOr(string calldata name, address defaultValue) external view returns (address);
    function startBroadcast() external;
    function stopBroadcast() external;
}

/**
 * @title DeployDualChain
 * @notice Human-signed deterministic deployment script for:
 *         - Kaia Kairos Testnet (chainId 1001) & Kaia Mainnet (chainId 8217)
 *         - Sonic Blaze Testnet (chainId 57054) & Sonic Mainnet (chainId 146)
 *
 * Usage (Human Founder Only — Agents NEVER hold deployer keys):
 *   forge script script/DeployDualChain.s.sol:DeployDualChain --rpc-url kaia_kairos --broadcast --account founder-keystore
 *   forge script script/DeployDualChain.s.sol:DeployDualChain --rpc-url sonic_testnet --broadcast --account founder-keystore
 */
contract DeployDualChain {
    VmMinimal internal constant vm = VmMinimal(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external returns (ArenaVault vault, RelicItems relics) {
        address treasury = vm.envAddress("FOUNDER_TREASURY_ADDRESS");
        address settlementSigner = vm.envAddress("RAID_SETTLEMENT_SIGNER_ADDRESS");
        address stablecoin = vm.envOr("CHAIN_STABLECOIN_ADDRESS", address(0));
        uint256 forgeFeeWei = vm.envOr("RELIC_FORGE_FEE_WEI", uint256(0.05 ether));
        uint256 sonicFeeMProjectId = vm.envOr("SONIC_FEEM_PROJECT_ID", uint256(0));

        vm.startBroadcast();

        vault = new ArenaVault(treasury, settlementSigner, stablecoin);
        relics = new RelicItems(treasury, forgeFeeWei);

        // Auto-register for 90% gas rebate when deploying to Sonic Mainnet (chainId 146)
        if (block.chainid == 146 && sonicFeeMProjectId > 0) {
            vault.registerMe(sonicFeeMProjectId);
            relics.registerMe(sonicFeeMProjectId);
        }

        vm.stopBroadcast();
    }
}
