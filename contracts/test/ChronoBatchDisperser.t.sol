// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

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

        ChronoBatchDisperser freshDisperser = new ChronoBatchDisperser();

        address[] memory recipients = new address[](count);
        for (uint256 i = 0; i < count; i++) {
            recipients[i] = address(uint160(0x10000 + i));
        }

        uint256 beforeTreasury = chrono.balanceOf(address(this));
        chrono.approve(address(freshDisperser), totalNeeded);
        freshDisperser.batchDisperseEqual(address(chrono), address(this), recipients, amountEach);

        require(chrono.allowance(address(this), address(freshDisperser)) == 0, "Zero residual allowance expected");
        require(chrono.balanceOf(address(this)) == beforeTreasury - totalNeeded, "Exact treasury debit");
        require(freshDisperser.uniqueRecipientsDispersed() == count, "Unique recipient count tracked");
        for (uint256 i = 0; i < count; i++) {
            require(chrono.balanceOf(recipients[i]) >= amountEach, "Recipient credited");
        }
    }

    function test_blocksDuplicateAndUnauthorizedFunderAndPause() public {
        address[] memory dup = new address[](2);
        dup[0] = address(0x2222);
        dup[1] = address(0x2222);
        chrono.approve(address(disperser), 1000e18);

        (bool okDup,) = address(disperser).call(
            abi.encodeWithSelector(disperser.batchDisperseEqual.selector, address(chrono), address(this), dup, 500e18)
        );
        require(!okDup, "Duplicate recipient must revert");

        address[] memory single = new address[](1);
        single[0] = address(0x3333);
        (bool okBadFunder,) = address(disperser).call(
            abi.encodeWithSelector(disperser.batchDisperseEqual.selector, address(chrono), address(0x9999), single, 500e18)
        );
        require(!okBadFunder, "Unpinned funder must revert");

        disperser.setPaused(true);
        (bool okPaused,) = address(disperser).call(
            abi.encodeWithSelector(disperser.batchDisperseEqual.selector, address(chrono), address(this), single, 500e18)
        );
        require(!okPaused, "Paused disperser must revert");
    }
}
