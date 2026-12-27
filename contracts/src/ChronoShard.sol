// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title ChronoShard ($CHRONO)
 * @notice Fixed-supply Dual-Chain (Kaia Mainnet 8217 + Sonic Mainnet 146) Raid Utility & Qualified Genesis Airdrop ERC-20.
 *         - Immutable 100,000,000 CHRONO initial cap (zero post-deploy minting beyond INITIAL_SUPPLY, zero presale/sale).
 *         - User wallet balances are 100% non-custodial (`claimGenesisDrop` requires zero ERC-20 approvals or permits).
 *         - Trust Boundary Disclosure (Q4M-SC-02): 40,000,000 CHRONO (40%) is escrowed in `address(this)` and released via
 *           EIP-712 `AirdropClaim` vouchers signed by ChronosLabs' IAM-isolated `airdropSigner` (`owner` may rotate `airdropSigner`
 *           via `setAirdropSigner` for key-compromise recovery); 60,000,000 CHRONO (60%) is held by `treasury` for DEX liquidity,
 *           Season Raid Mining & ChronosLabs Protocol Reserve.
 *         - Deflationary gameplay combat sink: `burnForOverdrive(levels)` permanently burns 500 CHRONO/level for +5% Raid DMG
 *           (up to Level 5 = +25% Overdrive) while generating Sonic 90% FeeM (#282) gas rebates.
 */
contract ChronoShard {
    address public constant SONIC_FEEM_REGISTRY = 0xDC2B0D2Dd2b7759D97D50db4eabDC36973110830;

    string public constant name = "ChronoRaid Shard";
    string public constant symbol = "CHRONO";
    uint8 public constant decimals = 18;

    uint256 public constant INITIAL_SUPPLY = 100_000_000e18;
    uint256 public constant AIRDROP_POOL_ALLOCATION = 40_000_000e18;
    uint256 public constant TREASURY_RESERVE_ALLOCATION = 60_000_000e18;

    uint256 public constant FOUNDING_VANGUARD_LIMIT = 100;
    uint256 public constant MAX_SINGLE_BASE_CLAIM = 25_000e18;
    uint256 public constant REFERRAL_BONUS = 2_500e18;
    uint256 public constant OVERDRIVE_BURN_UNIT = 500e18;
    uint256 public constant MAX_OVERDRIVE_LEVEL = 5;

    bytes32 public constant AIRDROP_CLAIM_TYPEHASH =
        keccak256("AirdropClaim(address claimant,uint256 baseAmount,address referrer,uint256 deadline)");
    bytes32 public immutable DOMAIN_SEPARATOR;

    address public immutable owner;
    address public immutable treasury;
    address public airdropSigner;

    uint256 public totalSupply;
    uint256 public airdropPoolRemaining;
    uint256 public totalGenesisClaimants;
    uint256 public totalBurned;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => bool) public hasClaimedGenesis;
    mapping(address => uint256) public referralCount;
    mapping(address => uint256) public referralEarned;
    mapping(address => uint256) public overdriveLevel;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event GenesisDropClaimed(
        address indexed claimant,
        uint256 indexed claimIndex,
        uint256 claimantAmount,
        address indexed referrer,
        uint256 referrerAmount
    );
    event OverdriveBurned(address indexed player, uint256 newOverdriveLevel, uint256 burnedAmount);
    event AirdropSignerUpdated(address indexed newSigner);

    error Unauthorized();
    error InvalidAddress();
    error InvalidAmount();
    error InsufficientBalance();
    error InsufficientAllowance();
    error AlreadyClaimed();
    error ClaimExpired();
    error InvalidSignature();
    error InsufficientAirdropPool();
    error InvalidOverdriveLevel();

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    constructor(address _treasury, address _airdropSigner) {
        if (_treasury == address(0) || _airdropSigner == address(0)) revert InvalidAddress();
        owner = msg.sender;
        treasury = _treasury;
        airdropSigner = _airdropSigner;

        totalSupply = INITIAL_SUPPLY;
        airdropPoolRemaining = AIRDROP_POOL_ALLOCATION;

        balanceOf[address(this)] = AIRDROP_POOL_ALLOCATION;
        emit Transfer(address(0), address(this), AIRDROP_POOL_ALLOCATION);

        balanceOf[_treasury] = TREASURY_RESERVE_ALLOCATION;
        emit Transfer(address(0), _treasury, TREASURY_RESERVE_ALLOCATION);

        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("ChronoRaidShard")),
                keccak256(bytes("1")),
                block.chainid,
                address(this)
            )
        );
    }

    /// @notice Registers this contract with Sonic Fee Monetization (90% gas rebate, Project #282).
    function registerMe(uint256 feeMProjectId) external onlyOwner {
        (bool ok,) = SONIC_FEEM_REGISTRY.call(
            abi.encodeWithSignature("selfRegister(uint256)", feeMProjectId)
        );
        require(ok, "FeeM registration failed");
    }

    function setAirdropSigner(address newSigner) external onlyOwner {
        if (newSigner == address(0)) revert InvalidAddress();
        airdropSigner = newSigner;
        emit AirdropSignerUpdated(newSigner);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed < amount) revert InsufficientAllowance();
        if (allowed != type(uint256).max) {
            allowance[from][msg.sender] = allowed - amount;
        }
        _transfer(from, to, amount);
        return true;
    }

    /// @notice Returns remaining Founding 100 Raiders 5x Multiplier spots on this chain.
    function foundingSpotsRemaining() external view returns (uint256) {
        if (totalGenesisClaimants >= FOUNDING_VANGUARD_LIMIT) return 0;
        return FOUNDING_VANGUARD_LIMIT - totalGenesisClaimants;
    }

    /**
     * @notice Pull-claim Qualified Genesis Airdrop + Atomic 2-Sided Viral Referral Mint.
     *         Requires air-gapped EIP-712 voucher issued only after Mainnet wallet liveness + verified 90s Boss Raid.
     */
    function claimGenesisDrop(
        uint256 baseAmount,
        address referrer,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        if (hasClaimedGenesis[msg.sender]) revert AlreadyClaimed();
        if (block.timestamp > deadline) revert ClaimExpired();
        if (baseAmount == 0 || baseAmount > MAX_SINGLE_BASE_CLAIM) revert InvalidAmount();

        bytes32 structHash = keccak256(
            abi.encode(AIRDROP_CLAIM_TYPEHASH, msg.sender, baseAmount, referrer, deadline)
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
        address recovered = ecrecover(digest, v, r, s);
        if (recovered == address(0) || recovered != airdropSigner) revert InvalidSignature();

        bool validRef = (referrer != address(0) && referrer != msg.sender);
        uint256 claimantAmount = validRef ? (baseAmount + REFERRAL_BONUS) : baseAmount;
        uint256 refAmount = validRef ? REFERRAL_BONUS : 0;
        uint256 totalOut = claimantAmount + refAmount;

        if (airdropPoolRemaining < totalOut) revert InsufficientAirdropPool();

        hasClaimedGenesis[msg.sender] = true;
        uint256 claimIndex = ++totalGenesisClaimants;
        airdropPoolRemaining -= totalOut;
        balanceOf[address(this)] -= totalOut;
        balanceOf[msg.sender] += claimantAmount;
        emit Transfer(address(this), msg.sender, claimantAmount);

        if (validRef) {
            balanceOf[referrer] += refAmount;
            referralCount[referrer] += 1;
            referralEarned[referrer] += refAmount;
            emit Transfer(address(this), referrer, refAmount);
        }

        emit GenesisDropClaimed(msg.sender, claimIndex, claimantAmount, referrer, refAmount);
    }

    /**
     * @notice Deflationary Gameplay Sink: permanently burns `levels * 500 CHRONO` to unlock
     *         permanent +5% Raid Damage Overdrive per level (up to Level 5 = +25% Overdrive).
     */
    function burnForOverdrive(uint256 levels) external {
        if (levels == 0 || overdriveLevel[msg.sender] + levels > MAX_OVERDRIVE_LEVEL) {
            revert InvalidOverdriveLevel();
        }
        uint256 burnCost = levels * OVERDRIVE_BURN_UNIT;
        uint256 bal = balanceOf[msg.sender];
        if (bal < burnCost) revert InsufficientBalance();

        balanceOf[msg.sender] = bal - burnCost;
        totalSupply -= burnCost;
        totalBurned += burnCost;
        uint256 nextLevel = overdriveLevel[msg.sender] + levels;
        overdriveLevel[msg.sender] = nextLevel;

        emit Transfer(msg.sender, address(0), burnCost);
        emit OverdriveBurned(msg.sender, nextLevel, burnCost);
    }

    function _transfer(address from, address to, uint256 amount) internal {
        if (to == address(0)) revert InvalidAddress();
        uint256 bal = balanceOf[from];
        if (bal < amount) revert InsufficientBalance();
        balanceOf[from] = bal - amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}
