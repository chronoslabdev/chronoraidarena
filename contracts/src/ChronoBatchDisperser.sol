// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20TransferFrom {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/**
 * @title ChronoBatchDisperser
 * @notice Minimal, owner-restricted, non-custodial ERC-20 batch dispersal contract for ChronoRaid Arena
 *         Vanguard Beacon distributions on Sonic Mainnet (146, FeeM Project #282) and Kaia Mainnet (8217).
 *         - Holds zero token or native balances across transactions.
 *         - Emits only standard ERC-20 `Transfer` events via `token.transferFrom(treasury, recipient, amountEach)`
 *           (zero promotional hex calldata spam).
 */
contract ChronoBatchDisperser {
    address public constant SONIC_FEEM_REGISTRY = 0xDC2B0D2Dd2b7759D97D50db4eabDC36973110830;

    address public immutable owner;
    uint256 public totalRecipientsDispersed;
    uint256 public totalTokensDispersed;

    event BatchDispersed(
        address indexed token,
        address indexed funder,
        uint256 recipientCount,
        uint256 amountEach,
        uint256 totalAmount
    );

    error Unauthorized();
    error InvalidInput();
    error TransferFailed(address recipient);

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    /// @notice Registers this contract with Sonic Fee Monetization (90% gas rebate, Project #282) on Sonic (146).
    function registerMe(uint256 feeMProjectId) external onlyOwner {
        (bool ok,) = SONIC_FEEM_REGISTRY.call(
            abi.encodeWithSignature("selfRegister(uint256)", feeMProjectId)
        );
        require(ok, "FeeM registration failed");
    }

    /// @notice Disperses `amountEach` of `token` from `funder` to each non-zero recipient in `recipients`.
    function batchDisperseEqual(
        address token,
        address funder,
        address[] calldata recipients,
        uint256 amountEach
    ) external onlyOwner {
        uint256 len = recipients.length;
        if (token == address(0) || funder == address(0) || len == 0 || len > 200 || amountEach == 0) {
            revert InvalidInput();
        }
        IERC20TransferFrom erc20 = IERC20TransferFrom(token);
        for (uint256 i = 0; i < len; ) {
            address to = recipients[i];
            if (to == address(0)) revert InvalidInput();
            if (!erc20.transferFrom(funder, to, amountEach)) revert TransferFailed(to);
            unchecked {
                ++i;
            }
        }
        uint256 batchTotal = len * amountEach;
        totalRecipientsDispersed += len;
        totalTokensDispersed += batchTotal;
        emit BatchDispersed(token, funder, len, amountEach, batchTotal);
    }
}
