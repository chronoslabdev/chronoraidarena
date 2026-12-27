// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title RelicItems
 * @notice Minimal dynamic relic crafting & elemental reroll sink for ChronoRaid Arena.
 *         100% of native crafting micro-fees (`forgeFeeWei`) push-transfer atomically to the immutable EOA `treasury`
 *         (send exact `forgeFeeWei`; overpayments are not refunded), while generating Sonic 90% FeeM (#282) rebates on Sonic (146).
 */
contract RelicItems {
    address public constant SONIC_FEEM_REGISTRY = 0xDC2B0D2Dd2b7759D97D50db4eabDC36973110830;

    address public immutable owner;
    address public immutable treasury;
    uint256 public forgeFeeWei;

    mapping(address => mapping(uint256 => uint256)) public relicPower;

    event RelicForged(address indexed player, uint256 indexed relicId, uint256 newPower, uint256 feePaid);

    error Unauthorized();
    error InsufficientFee();
    error TransferFailed();

    constructor(address _treasury, uint256 _forgeFeeWei) {
        if (_treasury == address(0)) revert Unauthorized();
        owner = msg.sender;
        treasury = _treasury;
        forgeFeeWei = _forgeFeeWei;
    }

    function registerMe(uint256 feeMProjectId) external {
        if (msg.sender != owner) revert Unauthorized();
        (bool ok,) = SONIC_FEEM_REGISTRY.call(
            abi.encodeWithSignature("selfRegister(uint256)", feeMProjectId)
        );
        require(ok, "FeeM registration failed");
    }

    function forgeRelic(uint256 relicId) external payable {
        if (msg.value < forgeFeeWei) revert InsufficientFee();
        relicPower[msg.sender][relicId] += 1;
        (bool ok,) = treasury.call{value: msg.value}("");
        if (!ok) revert TransferFailed();
        emit RelicForged(msg.sender, relicId, relicPower[msg.sender][relicId], msg.value);
    }
}
