// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Minimal {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/**
 * @title ArenaVault
 * @notice Dual-chain (Kaia 8217 + Sonic 146) Boss Raid settlement vault with pull-over-push accounting.
 *         - Supports both native gas coin (KAIA / S, token == address(0)) and whitelisted stablecoins (USDT / USDC; standard
 *           non-fee-on-transfer tokens only, Q4M-SC-28).
 *         - Atomic split on every paid entry/pass: 81% Prize Pool, 15% Referrer (or Treasury if none), 4% Treasury.
 *         - Trust Boundary Disclosure (Q4M-SC-06): There is no direct admin withdraw function on `activePrizePool`;
 *           `activePrizePool` rewards move to `claimable[player]` via EIP-712 `RewardClaim` vouchers signed by ChronosLabs'
 *           IAM-isolated `settlementSigner` (`owner` may rotate `settlementSigner` and whitelist standard ERC-20 tokens).
 *           Once credited to `claimable[account][token]`, funds are non-custodial and pull-withdrawable solely by `account`.
 *         - Official Sonic FeeM registration hook (90% gas fee rebate on Sonic Mainnet, Project #282).
 */
contract ArenaVault {
    address public constant SONIC_FEEM_REGISTRY = 0xDC2B0D2Dd2b7759D97D50db4eabDC36973110830;

    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant PRIZE_POOL_BPS = 8_100; // 81%
    uint256 public constant REFERRAL_BPS = 1_500;   // 15%
    uint256 public constant TREASURY_BPS = 400;     // 4%

    bytes32 public constant CLAIM_TYPEHASH =
        keccak256("RewardClaim(uint256 raidDay,address player,address token,uint256 amount,uint256 nonce)");
    bytes32 public immutable DOMAIN_SEPARATOR;

    address public immutable owner;
    address public immutable treasury;
    address public settlementSigner;

    uint256 private _unlocked = 1;

    mapping(address => bool) public allowedTokens; // address(0) == native KAIA or S
    mapping(address => address) public referrerOf;
    mapping(address => uint256) public seasonPassExpiry;

    // Pull-payment accounting per token (address(0) for native coin)
    mapping(address => mapping(address => uint256)) public claimable;
    mapping(address => uint256) public activePrizePool;
    mapping(address => uint256) public totalEscrowedLiabilities;
    mapping(address => uint256) public nonces;

    event SeasonPassPurchased(address indexed player, address indexed token, uint256 price, uint256 expiry, address indexed referrer);
    event RaidEntered(uint256 indexed raidDay, address indexed player, address indexed token, uint256 amount, address referrer);
    event ReferralCredited(address indexed referrer, address indexed player, address indexed token, uint256 amount);
    event RewardSettled(uint256 indexed raidDay, address indexed player, address indexed token, uint256 amount, uint256 nonce);
    event Withdrawn(address indexed account, address indexed token, uint256 amount);

    error Unauthorized();
    error InvalidToken();
    error InvalidAmount();
    error InvalidSignature();
    error InsufficientPool();
    error TransferFailed();
    error ReentrancyBlocked();

    modifier nonReentrant() {
        if (_unlocked != 1) revert ReentrancyBlocked();
        _unlocked = 2;
        _;
        _unlocked = 1;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    constructor(address _treasury, address _settlementSigner, address _initialStablecoin) {
        if (_treasury == address(0) || _settlementSigner == address(0)) revert Unauthorized();
        owner = msg.sender;
        treasury = _treasury;
        settlementSigner = _settlementSigner;

        allowedTokens[address(0)] = true;
        if (_initialStablecoin != address(0)) {
            allowedTokens[_initialStablecoin] = true;
        }

        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("ChronoRaidArena")),
                keccak256(bytes("1")),
                block.chainid,
                address(this)
            )
        );
    }

    /// @notice Registers this contract with Sonic Fee Monetization (90% gas rebate).
    function registerMe(uint256 feeMProjectId) external onlyOwner {
        (bool ok,) = SONIC_FEEM_REGISTRY.call(
            abi.encodeWithSignature("selfRegister(uint256)", feeMProjectId)
        );
        require(ok, "FeeM registration failed");
    }

    function setAllowedToken(address token, bool allowed) external onlyOwner {
        allowedTokens[token] = allowed;
    }

    function setSettlementSigner(address newSigner) external onlyOwner {
        if (newSigner == address(0)) revert Unauthorized();
        settlementSigner = newSigner;
    }

    function purchaseSeasonPass(address token, uint256 amount, address referrer) external payable nonReentrant {
        _collectAndSplit(token, amount, referrer);
        uint256 baseTime = seasonPassExpiry[msg.sender] > block.timestamp
            ? seasonPassExpiry[msg.sender]
            : block.timestamp;
        uint256 newExpiry = baseTime + 30 days;
        seasonPassExpiry[msg.sender] = newExpiry;
        emit SeasonPassPurchased(msg.sender, token, amount, newExpiry, referrerOf[msg.sender]);
    }

    function enterBossRaid(uint256 raidDay, address token, uint256 amount, address referrer) external payable nonReentrant {
        _collectAndSplit(token, amount, referrer);
        emit RaidEntered(raidDay, msg.sender, token, amount, referrerOf[msg.sender]);
    }

    function claimRaidReward(
        uint256 raidDay,
        address token,
        uint256 amount,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        if (amount == 0) revert InvalidAmount();
        if (activePrizePool[token] < amount) revert InsufficientPool();

        uint256 nonce = nonces[msg.sender]++;
        bytes32 structHash = keccak256(abi.encode(CLAIM_TYPEHASH, raidDay, msg.sender, token, amount, nonce));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
        address recovered = ecrecover(digest, v, r, s);
        if (recovered == address(0) || recovered != settlementSigner) revert InvalidSignature();

        activePrizePool[token] -= amount;
        claimable[token][msg.sender] += amount;
        emit RewardSettled(raidDay, msg.sender, token, amount, nonce);
    }

    function withdraw(address token) external nonReentrant {
        uint256 amount = claimable[token][msg.sender];
        if (amount == 0) revert InvalidAmount();

        claimable[token][msg.sender] = 0;
        totalEscrowedLiabilities[token] -= amount;

        if (token == address(0)) {
            (bool ok,) = msg.sender.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            if (!IERC20Minimal(token).transfer(msg.sender, amount)) revert TransferFailed();
        }
        emit Withdrawn(msg.sender, token, amount);
    }

    function _collectAndSplit(address token, uint256 amount, address candidateReferrer) internal {
        if (!allowedTokens[token]) revert InvalidToken();
        if (amount == 0) revert InvalidAmount();

        if (token == address(0)) {
            if (msg.value != amount) revert InvalidAmount();
        } else {
            if (msg.value != 0) revert InvalidAmount();
            if (!IERC20Minimal(token).transferFrom(msg.sender, address(this), amount)) revert TransferFailed();
        }

        if (referrerOf[msg.sender] == address(0) && candidateReferrer != address(0) && candidateReferrer != msg.sender) {
            referrerOf[msg.sender] = candidateReferrer;
        }
        address ref = referrerOf[msg.sender];

        uint256 prizeShare = (amount * PRIZE_POOL_BPS) / BPS_DENOMINATOR;
        uint256 refShare = (amount * REFERRAL_BPS) / BPS_DENOMINATOR;
        uint256 treasuryShare = amount - prizeShare - refShare;

        activePrizePool[token] += prizeShare;

        if (ref != address(0)) {
            claimable[token][ref] += refShare;
            claimable[token][treasury] += treasuryShare;
            emit ReferralCredited(ref, msg.sender, token, refShare);
        } else {
            claimable[token][treasury] += (treasuryShare + refShare);
        }

        totalEscrowedLiabilities[token] += amount;
    }
}
