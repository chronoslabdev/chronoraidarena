// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../src/ChronoShard.sol";

interface VmShard {
    function prank(address msgSender) external;
    function warp(uint256 newTimestamp) external;
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function addr(uint256 privateKey) external pure returns (address);
    function expectRevert(bytes4 revertData) external;
}

/**
 * @notice 10,000-Run Foundry Fuzz & Security Invariant Suite for ChronoShard ($CHRONO).
 */
contract ChronoShardTest {
    VmShard internal constant vm = VmShard(address(uint160(uint256(keccak256("hevm cheat code")))));

    ChronoShard internal shard;
    address internal treasury = address(0xBEEF);
    uint256 internal signerPk = 0xC4A0516E;
    address internal signer;
    address internal inviter = address(0xCAFE);
    address internal raider = address(0xF00D);

    function setUp() public {
        signer = vm.addr(signerPk);
        shard = new ChronoShard(treasury, signer);
    }

    function test_InitialFixedSupplyAnd40PctAirdropEscrow() public view {
        assert(shard.totalSupply() == 100_000_000e18);
        assert(shard.airdropPoolRemaining() == 40_000_000e18);
        assert(shard.balanceOf(address(shard)) == 40_000_000e18);
        assert(shard.balanceOf(treasury) == 60_000_000e18);
        assert(shard.foundingSpotsRemaining() == 100);
    }

    /// @notice 10,000 fuzz runs proving exact supply conservation & 2-sided referral accounting.
    function testFuzz_GenesisClaimWithTwoSidedReferralConservesSupply(uint96 rawBase, bool withRef) public {
        uint256 baseAmount = (uint256(rawBase) % 25_000e18) + 1;
        address ref = withRef ? inviter : address(0);
        uint256 deadline = block.timestamp + 3600;

        bytes32 structHash = keccak256(
            abi.encode(shard.AIRDROP_CLAIM_TYPEHASH(), raider, baseAmount, ref, deadline)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", shard.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, digest);

        vm.prank(raider);
        shard.claimGenesisDrop(baseAmount, ref, deadline, v, r, s);

        uint256 expectedRaider = withRef ? (baseAmount + 2_500e18) : baseAmount;
        uint256 expectedInviter = withRef ? 2_500e18 : 0;

        assert(shard.hasClaimedGenesis(raider));
        assert(shard.totalGenesisClaimants() == 1);
        assert(shard.foundingSpotsRemaining() == 99);
        assert(shard.balanceOf(raider) == expectedRaider);
        assert(shard.balanceOf(inviter) == expectedInviter);
        assert(shard.airdropPoolRemaining() == 40_000_000e18 - expectedRaider - expectedInviter);
        assert(
            shard.balanceOf(address(shard)) + shard.balanceOf(treasury) + shard.balanceOf(raider) + shard.balanceOf(inviter)
                == shard.totalSupply()
        );
    }

    /// @notice Self-referral never double-mints the 2-sided referral bonus, and replay is strictly blocked.
    function test_SelfReferralIgnoredAndReplayBlocked() public {
        uint256 baseAmount = 12_500e18;
        uint256 deadline = block.timestamp + 3600;
        bytes32 structHash = keccak256(
            abi.encode(shard.AIRDROP_CLAIM_TYPEHASH(), raider, baseAmount, raider, deadline)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", shard.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, digest);

        vm.prank(raider);
        shard.claimGenesisDrop(baseAmount, raider, deadline, v, r, s);

        // Self-referral gets ONLY baseAmount (no +2,500 + 2,500 exploit!)
        assert(shard.balanceOf(raider) == baseAmount);
        assert(shard.airdropPoolRemaining() == 40_000_000e18 - baseAmount);

        // Replay must revert with AlreadyClaimed()
        vm.prank(raider);
        vm.expectRevert(ChronoShard.AlreadyClaimed.selector);
        shard.claimGenesisDrop(baseAmount, raider, deadline, v, r, s);
    }

    /// @notice Deflationary gameplay utility: burning CHRONO permanently reduces totalSupply and upgrades Overdrive.
    function test_BurnForOverdriveReducesSupplyAndCapsAtLevel5() public {
        uint256 baseAmount = 12_500e18;
        uint256 deadline = block.timestamp + 3600;
        bytes32 structHash = keccak256(
            abi.encode(shard.AIRDROP_CLAIM_TYPEHASH(), raider, baseAmount, address(0), deadline)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", shard.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, digest);

        vm.prank(raider);
        shard.claimGenesisDrop(baseAmount, address(0), deadline, v, r, s);

        vm.prank(raider);
        shard.burnForOverdrive(3);

        assert(shard.overdriveLevel(raider) == 3);
        assert(shard.totalBurned() == 1_500e18);
        assert(shard.balanceOf(raider) == 11_000e18);
        assert(shard.totalSupply() == 100_000_000e18 - 1_500e18);

        // Exceeding MAX_OVERDRIVE_LEVEL (5) reverts cleanly
        vm.prank(raider);
        vm.expectRevert(ChronoShard.InvalidOverdriveLevel.selector);
        shard.burnForOverdrive(3);
    }
}
