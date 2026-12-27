// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../src/ChronoShard.sol";
import "../src/ChronoBatchDisperser.sol";

contract ChronoBatchDisperserTest {
    ChronoShard internal chrono;
    ChronoBatchDisperser internal disperser;

    address internal constant SIGNER = address(0xBEEF);

    function setUp() public {
        chrono = new ChronoShard(address(this), SIGNER);
        disperser = new ChronoBatchDisperser();
    }

    function testFuzz_batchDisperseEqualConservesBalances(uint8 countSeed, uint96 rawUnit) public {
        uint256 count = (uint256(countSeed) % 25) + 1;
        uint256 amountEach = (uint256(rawUnit) % 1_000e18) + 1e18;
        uint256 totalNeeded = count * amountEach;

        address[] memory recipients = new address[](count);
        for (uint256 i = 0; i < count; i++) {
            recipients[i] = address(uint160(0x10000 + i));
        }

        uint256 beforeTreasury = chrono.balanceOf(address(this));
        chrono.approve(address(disperser), totalNeeded);
        disperser.batchDisperseEqual(address(chrono), address(this), recipients, amountEach);

        require(chrono.allowance(address(this), address(disperser)) == 0, "Zero residual allowance expected");
        require(chrono.balanceOf(address(this)) == beforeTreasury - totalNeeded, "Exact treasury debit");
        require(disperser.totalRecipientsDispersed() == count, "Recipient count tracked");
        for (uint256 i = 0; i < count; i++) {
            require(chrono.balanceOf(recipients[i]) == amountEach, "Recipient credited");
        }
    }
}
