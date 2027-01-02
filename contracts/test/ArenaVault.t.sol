// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../src/ArenaVault.sol";
import "../src/RelicItems.sol";

interface Vm {
    function prank(address msgSender) external;
    function deal(address who, uint256 newBalance) external;
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function addr(uint256 privateKey) external pure returns (address);
    function expectRevert(bytes4 revertData) external;
}

contract RevertingReferrer {
    receive() external payable {
        revert("REFERRER_REVERTS_ON_PUSH");
    }
}

contract MaliciousReentrantWinner {
    ArenaVault public immutable vault;
    uint256 public attackCount;

    constructor(ArenaVault _vault) {
        vault = _vault;
    }

    function attackWithdraw() external {
        vault.withdraw(address(0));
    }

    receive() external payable {
        if (attackCount < 2) {
            attackCount++;
            vault.withdraw(address(0));
        }
    }
}

/**
 * @notice Pre-Mainnet Foundry 10,000-Run Fuzz & Adversarial Security Test Suite.
 *         Zero external submodule dependencies so Cloud Build executes deterministically.
 */
contract ArenaVaultTest {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    ArenaVault internal vault;
    RelicItems internal relics;

    address internal treasury = address(0xBEEF);
    uint256 internal signerPk = 0xA11CE5E771E;
    address internal signer;
    address internal referrer = address(0xCAFE);
    address internal raider = address(0xF00D);

    function setUp() public {
        signer = vm.addr(signerPk);
        vault = new ArenaVault(treasury, signer, address(0));
        relics = new RelicItems(treasury, 0.0001 ether);
    }

    /// @notice 10,000 fuzz runs proving 81% + 15% + 4% == 100% wei conservation with zero dust loss.
    function testFuzz_AtomicSplitMaintainsExactSolvency(uint96 entryWei) public {
        if (entryWei == 0) return;
        vm.deal(raider, entryWei);
        vm.prank(raider);
        vault.enterBossRaid{value: entryWei}(1, address(0), entryWei, referrer);

        uint256 expectedPool = (uint256(entryWei) * 8100) / 10000;
        uint256 expectedRef = (uint256(entryWei) * 1500) / 10000;
        uint256 expectedTreasury = uint256(entryWei) - expectedPool - expectedRef;

        assert(vault.activePrizePool(address(0)) == expectedPool);
        assert(vault.claimable(address(0), referrer) == expectedRef);
        assert(vault.claimable(address(0), treasury) == expectedTreasury);
        assert(
            expectedPool + expectedRef + expectedTreasury == uint256(entryWei)
        );
        assert(address(vault).balance == vault.totalEscrowedLiabilities(address(0)));
    }

    /// @notice 10,000 fuzz runs proving self-referral (referrer == msg.sender) NEVER siphons 15% cashback.
    function testFuzz_SelfReferralBlockedRoutesToTreasury(uint96 passWei) public {
        if (passWei == 0) return;
        vm.deal(raider, passWei);
        vm.prank(raider);
        vault.purchaseSeasonPass{value: passWei}(address(0), passWei, raider);

        assert(vault.referrerOf(raider) == address(0));
        assert(vault.claimable(address(0), raider) == 0);

        uint256 expectedPool = (uint256(passWei) * 8100) / 10000;
        uint256 expectedTreasury = uint256(passWei) - expectedPool;
        assert(vault.claimable(address(0), treasury) == expectedTreasury);
        assert(address(vault).balance == vault.totalEscrowedLiabilities(address(0)));
    }

    /// @notice Pull-over-push guarantee: a reverting referrer contract can NEVER DoS player raid entries.
    function test_MaliciousRevertingReferrerCannotDoSRaidEntry() public {
        RevertingReferrer badRef = new RevertingReferrer();
        vm.deal(raider, 1 ether);
        vm.prank(raider);
        vault.enterBossRaid{value: 1 ether}(1, address(0), 1 ether, address(badRef));

        assert(vault.claimable(address(0), address(badRef)) == 0.15 ether);
        assert(vault.activePrizePool(address(0)) == 0.81 ether);
    }

    /// @notice End-to-end EIP-712 RewardClaim ECDSA verification + replay nonce protection.
    function test_ValidEip712VoucherClaimAndReplayBlocked() public {
        vm.deal(raider, 2 ether);
        vm.prank(raider);
        vault.enterBossRaid{value: 2 ether}(1, address(0), 2 ether, referrer);

        uint256 rewardAmount = 0.5 ether;
        uint256 nonce = vault.nonces(raider);
        bytes32 structHash = keccak256(
            abi.encode(vault.CLAIM_TYPEHASH(), uint256(1), raider, address(0), rewardAmount, nonce)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", vault.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerPk, digest);

        vm.prank(raider);
        vault.claimRaidReward(1, address(0), rewardAmount, v, r, s);
        assert(vault.claimable(address(0), raider) == rewardAmount);
        assert(vault.nonces(raider) == 1);

        // Replaying the identical signature MUST revert with InvalidSignature()
        vm.prank(raider);
        vm.expectRevert(ArenaVault.InvalidSignature.selector);
        vault.claimRaidReward(1, address(0), rewardAmount, v, r, s);

        // Pull withdrawal transfers exact reward and preserves totalEscrowedLiabilities solvency
        uint256 beforeBal = raider.balance;
        vm.prank(raider);
        vault.withdraw(address(0));
        assert(raider.balance == beforeBal + rewardAmount);
        assert(address(vault).balance == vault.totalEscrowedLiabilities(address(0)));
    }

    /// @notice Reentrancy attack on withdraw() is defeated by nonReentrant + CEI state zeroing.
    function test_ReentrancyAttackOnWithdrawBlocked() public {
        MaliciousReentrantWinner attacker = new MaliciousReentrantWinner(vault);

        // Fund pool and credit attacker as referrer
        vm.deal(raider, 1 ether);
        vm.prank(raider);
        vault.enterBossRaid{value: 1 ether}(1, address(0), 1 ether, address(attacker));
        assert(vault.claimable(address(0), address(attacker)) == 0.15 ether);

        // Attacker's receive() attempts recursive vault.withdraw(), causing outer call to revert
        vm.expectRevert(ArenaVault.TransferFailed.selector);
        attacker.attackWithdraw();

        // Vault funds remain 100% intact
        assert(address(vault).balance == 1 ether);
    }
}
