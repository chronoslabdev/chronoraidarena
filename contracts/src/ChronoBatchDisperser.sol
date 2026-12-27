// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/**
 * @title ChronoBatchDisperser
 * @notice Hardened, owner-restricted, non-custodial ERC-20 batch dispersal contract for ChronoRaid Arena
 *         Vanguard Beacon distributions on Sonic Mainnet (146, FeeM Project #282) and Kaia Mainnet (8217).
 *         - Holds zero token or native balances across transactions.
 *         - Pulls strictly from the pinned `authorizedFunder` (never arbitrary third-party approvers, Q4M-DL-08).
 *         - Enforces two-step ownership rotation, emergency pause circuit breaker, SafeERC20-compatible
 *           low-level `transferFrom` returndata verification, 100-recipient batch gas ceiling, and on-chain
 *           per-token duplicate-recipient prevention (`hasReceived`, Q4M-DL-29..36).
 *         - Historical Deployment Note: The v1 Mainnet dispersers (`0x78642769ab8ad2cae177503d8c572d720516ef06` on
 *           Sonic 146 & `0x20053eb9d614f758ca27202c7879838fa5b8d5a0` on Kaia 8217) completed their 2,000-wallet
 *           dispersal with exact-amount approvals (`0 wei` residual allowance remaining).
 */
contract ChronoBatchDisperser {
    address public constant SONIC_FEEM_REGISTRY = 0xDC2B0D2Dd2b7759D97D50db4eabDC36973110830;
    uint256 public constant MAX_BATCH_RECIPIENTS = 100;

    address public owner;
    address public pendingOwner;
    address public authorizedFunder;
    bool public paused;

    uint256 public totalRecipientsDispersed;
    uint256 public uniqueRecipientsDispersed;
    uint256 public totalTokensDispersed;

    mapping(address => mapping(address => bool)) public hasReceived;

    event BatchDispersed(
        address indexed token,
        address indexed funder,
        uint256 recipientCount,
        uint256 amountEach,
        uint256 totalAmount
    );
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event AuthorizedFunderUpdated(address indexed newFunder);
    event PauseToggled(bool isPaused);
    event FeeMRegistered(uint256 indexed feeMProjectId);

    error Unauthorized();
    error ContractPaused();
    error InvalidInput();
    error DuplicateRecipient(address recipient);
    error TransferFailed(address recipient);

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    constructor() {
        owner = msg.sender;
        authorizedFunder = msg.sender;
    }

    function setAuthorizedFunder(address newFunder) external onlyOwner {
        if (newFunder == address(0)) revert InvalidInput();
        authorizedFunder = newFunder;
        emit AuthorizedFunderUpdated(newFunder);
    }

    function setPaused(bool isPaused) external onlyOwner {
        paused = isPaused;
        emit PauseToggled(isPaused);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert InvalidInput();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert Unauthorized();
        address prev = owner;
        owner = msg.sender;
        pendingOwner = address(0);
        emit OwnershipTransferred(prev, msg.sender);
    }

    /// @notice Registers this contract with Sonic Fee Monetization (90% gas rebate, Project #282) strictly on Sonic (146).
    function registerMe(uint256 feeMProjectId) external onlyOwner {
        if (block.chainid != 146 || SONIC_FEEM_REGISTRY.code.length == 0) revert InvalidInput();
        (bool ok,) = SONIC_FEEM_REGISTRY.call(
            abi.encodeWithSignature("selfRegister(uint256)", feeMProjectId)
        );
        require(ok, "FeeM registration failed");
        emit FeeMRegistered(feeMProjectId);
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        if (token.code.length == 0) revert InvalidInput();
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(0x23b872dd, from, to, amount)
        );
        if (!ok || (ret.length > 0 && (ret.length < 32 || !abi.decode(ret, (bool))))) {
            revert TransferFailed(to);
        }
    }

    /// @notice Disperses `amountEach` of `token` from pinned `authorizedFunder` to unique non-zero `recipients`.
    function batchDisperseEqual(
        address token,
        address funder,
        address[] calldata recipients,
        uint256 amountEach
    ) external onlyOwner {
        if (paused) revert ContractPaused();
        if (funder != authorizedFunder) revert Unauthorized();
        uint256 len = recipients.length;
        if (token == address(0) || funder == address(0) || len == 0 || len > MAX_BATCH_RECIPIENTS || amountEach == 0) {
            revert InvalidInput();
        }

        for (uint256 i = 0; i < len; ) {
            address to = recipients[i];
            if (
                to == address(0) ||
                to == address(0xdEaD) ||
                to == address(this) ||
                to == token ||
                to == funder
            ) {
                revert InvalidInput();
            }
            if (hasReceived[token][to]) revert DuplicateRecipient(to);
            hasReceived[token][to] = true;
            _safeTransferFrom(token, funder, to, amountEach);
            unchecked {
                ++i;
            }
        }
        uint256 batchTotal = len * amountEach;
        totalRecipientsDispersed += len;
        uniqueRecipientsDispersed += len;
        totalTokensDispersed += batchTotal;
        emit BatchDispersed(token, funder, len, amountEach, batchTotal);
    }
}
