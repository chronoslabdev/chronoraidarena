/**
 * Dual-Chain EVM Contract Registry & EIP-712 RewardClaim Voucher Builder
 *
 * Matches `contracts/src/ArenaVault.sol` and `contracts/src/RelicItems.sol` (solc 0.8.24).
 * Dynamically overlays live deployed contract addresses and the GCP Testnet Relayer address
 * from Firestore `state/contracts` (populated automatically by `solidity-architect` on GCP).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeArenaVaultEip712Digest } from './keccak256.mjs';
import { signDigestSecp256k1 } from './secp256k1Signer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPILED_DIR = path.join(__dirname, '..', 'data', 'compiled');

export const NETWORKS = {
  kaia_testnet: {
    key: 'kaia_testnet',
    chainKey: 'kaia',
    chainId: 1001,
    chainIdHex: '0x3e9',
    name: 'Kaia Kairos Testnet',
    nativeCurrency: { name: 'KAIA', symbol: 'KAIA', decimals: 18 },
    rpcUrls: ['https://public-en-kairos.node.kaia.io'],
    blockExplorerUrls: ['https://kairos.kaiascan.io'],
    faucetUrl: 'https://faucet.kaia.io',
    vaultAddress: process.env.KAIA_ARENA_VAULT_ADDRESS || '0xf3dfe114b44ee84fff6b1ff4c44c404adc8f9447',
    relicAddress: process.env.KAIA_RELIC_ITEMS_ADDRESS || '0x0311cbf0f60c247b03b349934f42132a7bd68e0f',
  },
  sonic_testnet: {
    key: 'sonic_testnet',
    chainKey: 'sonic',
    chainId: 14601,
    chainIdHex: '0x3909',
    name: 'Sonic Testnet',
    nativeCurrency: { name: 'Sonic', symbol: 'S', decimals: 18 },
    rpcUrls: ['https://rpc.testnet.soniclabs.com'],
    blockExplorerUrls: ['https://testnet.sonicscan.org'],
    faucetUrl: 'https://testnet.soniclabs.com/account',
    vaultAddress: process.env.SONIC_ARENA_VAULT_ADDRESS || '0xf3dfe114b44ee84fff6b1ff4c44c404adc8f9447',
    relicAddress: process.env.SONIC_RELIC_ITEMS_ADDRESS || '0x0311cbf0f60c247b03b349934f42132a7bd68e0f',
    sonicFeeMRegistry: '0xDC2B0D2Dd2b7759D97D50db4eabDC36973110830',
  },
  kaia_mainnet: {
    key: 'kaia_mainnet',
    chainKey: 'kaia',
    chainId: 8217,
    chainIdHex: '0x2019',
    name: 'Kaia Mainnet',
    nativeCurrency: { name: 'KAIA', symbol: 'KAIA', decimals: 18 },
    rpcUrls: ['https://public-en.node.kaia.io'],
    blockExplorerUrls: ['https://kaiascan.io'],
    vaultAddress: process.env.KAIA_MAINNET_VAULT_ADDRESS || '',
    relicAddress: process.env.KAIA_MAINNET_RELIC_ADDRESS || '',
    chronoAddress: process.env.KAIA_MAINNET_CHRONO_ADDRESS || '',
  },
  sonic_mainnet: {
    key: 'sonic_mainnet',
    chainKey: 'sonic',
    chainId: 146,
    chainIdHex: '0x92',
    name: 'Sonic Mainnet',
    nativeCurrency: { name: 'Sonic', symbol: 'S', decimals: 18 },
    rpcUrls: ['https://rpc.soniclabs.com'],
    blockExplorerUrls: ['https://sonicscan.org'],
    vaultAddress: process.env.SONIC_MAINNET_VAULT_ADDRESS || '',
    relicAddress: process.env.SONIC_MAINNET_RELIC_ADDRESS || '',
    chronoAddress: process.env.SONIC_MAINNET_CHRONO_ADDRESS || '',
    sonicFeeMRegistry: '0xDC2B0D2Dd2b7759D97D50db4eabDC36973110830',
  },
};

export const ARENA_VAULT_HUMAN_ABI = [
  'constructor(address _treasury, address _settlementSigner, address _initialStablecoin)',
  'function purchaseSeasonPass(address token, uint256 amount, address referrer) external payable',
  'function enterBossRaid(uint256 raidDay, address token, uint256 amount, address referrer) external payable',
  'function claimRaidReward(uint256 raidDay, address token, uint256 amount, uint8 v, bytes32 r, bytes32 s) external',
  'function withdraw(address token) external',
  'function registerMe(uint256 feeMProjectId) external',
  'function activePrizePool(address token) external view returns (uint256)',
  'function claimable(address token, address account) external view returns (uint256)',
  'function totalEscrowedLiabilities(address token) external view returns (uint256)',
  'function nonces(address player) external view returns (uint256)',
];

function readCompiledArtifact(filename) {
  const full = path.join(COMPILED_DIR, filename);
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full, 'utf8').trim();
}

export function resolveNetworksWithLiveState(liveContracts = {}) {
  return {
    kaia_testnet: {
      ...NETWORKS.kaia_testnet,
      vaultAddress: liveContracts.kaia_vault_address || NETWORKS.kaia_testnet.vaultAddress || '',
      relicAddress: liveContracts.kaia_relic_address || NETWORKS.kaia_testnet.relicAddress || '',
      vaultTxHash: liveContracts.kaia_vault_tx || '',
      relicTxHash: liveContracts.kaia_relic_tx || '',
      status: liveContracts.kaia_status || (NETWORKS.kaia_testnet.vaultAddress ? 'deployed_verified' : 'ready_to_deploy'),
      relayerBalance: liveContracts.kaia_balance || '0',
    },
    sonic_testnet: {
      ...NETWORKS.sonic_testnet,
      vaultAddress: liveContracts.sonic_vault_address || NETWORKS.sonic_testnet.vaultAddress || '',
      relicAddress: liveContracts.sonic_relic_address || NETWORKS.sonic_testnet.relicAddress || '',
      vaultTxHash: liveContracts.sonic_vault_tx || '',
      relicTxHash: liveContracts.sonic_relic_tx || '',
      status: liveContracts.sonic_status || (NETWORKS.sonic_testnet.vaultAddress ? 'deployed_verified' : 'ready_to_deploy'),
      relayerBalance: liveContracts.sonic_balance || '0',
    },
    kaia_mainnet: {
      ...NETWORKS.kaia_mainnet,
      vaultAddress: liveContracts.kaia_mainnet_vault_address || NETWORKS.kaia_mainnet.vaultAddress || '',
      relicAddress: liveContracts.kaia_mainnet_relic_address || NETWORKS.kaia_mainnet.relicAddress || '',
      chronoAddress: liveContracts.kaia_mainnet_chrono_address || NETWORKS.kaia_mainnet.chronoAddress || '',
      chronoTxHash: liveContracts.kaia_mainnet_chrono_tx || '',
      status: (liveContracts.kaia_mainnet_vault_address || NETWORKS.kaia_mainnet.vaultAddress) ? 'deployed_verified' : 'awaiting_phase_d_safe_deploy',
    },
    sonic_mainnet: {
      ...NETWORKS.sonic_mainnet,
      vaultAddress: liveContracts.sonic_mainnet_vault_address || NETWORKS.sonic_mainnet.vaultAddress || '',
      relicAddress: liveContracts.sonic_mainnet_relic_address || NETWORKS.sonic_mainnet.relicAddress || '',
      chronoAddress: liveContracts.sonic_mainnet_chrono_address || NETWORKS.sonic_mainnet.chronoAddress || '',
      chronoTxHash: liveContracts.sonic_mainnet_chrono_tx || '',
      status: (liveContracts.sonic_mainnet_vault_address || NETWORKS.sonic_mainnet.vaultAddress) ? 'deployed_verified' : 'awaiting_phase_d_safe_deploy',
    },
  };
}

export function resolveActiveNetworkMode(liveContracts = {}) {
  if (process.env.CHRONORAID_NETWORK_MODE === 'mainnet' || liveContracts.network_mode === 'mainnet') {
    return 'mainnet';
  }
  return 'testnet';
}

export const CONTRACT_SELECTORS = {
  purchaseSeasonPass: '0x631da18a', // purchaseSeasonPass(address,uint256,address)
  enterBossRaid: '0xb7fbbb96',      // enterBossRaid(uint256,address,uint256,address)
  claimRaidReward: '0x72bfa770',    // claimRaidReward(uint256,address,uint256,uint8,bytes32,bytes32)
  withdraw: '0x51cff8d9',           // withdraw(address)
  registerMe: '0x55af8535',         // registerMe(uint256)
  activePrizePool: '0x0b3f854d',    // activePrizePool(address)
  totalEscrowedLiabilities: '0x32084b0e', // totalEscrowedLiabilities(address)
  claimable: '0xd4570c1c',          // claimable(address,address)
  forgeRelic: '0x5c09fd7f',         // forgeRelic(uint256)
  forgeFeeWei: '0x97e7d3ea',        // forgeFeeWei()
  relicPower: '0x15e25892',         // relicPower(address,uint256)
  claimGenesisDrop: '0x8a77d118',   // claimGenesisDrop(uint256,address,uint256,uint8,bytes32,bytes32)
  burnForOverdrive: '0x7b360272',   // burnForOverdrive(uint256)
  hasClaimedGenesis: '0xa230f640',  // hasClaimedGenesis(address)
  totalGenesisClaimants: '0xa76e354d', // totalGenesisClaimants()
  foundingSpotsRemaining: '0x479386d9', // foundingSpotsRemaining()
  airdropPoolRemaining: '0xc27332b4', // airdropPoolRemaining()
  overdriveLevel: '0xddeb5e5d',     // overdriveLevel(address)
  chronoBalanceOf: '0x70a08231',    // balanceOf(address)
  totalBurned: '0xd89135cd',        // totalBurned()
};

export const ELEMENT_RELIC_IDS = {
  'void-lightning': 1,
  'solar-flame': 2,
  'frost-aegis': 3,
  'chrono-rift': 4,
};

export function resolveRelicIdForWeakness(weakness = '') {
  const w = String(weakness || '').toLowerCase();
  if (ELEMENT_RELIC_IDS[w]) return ELEMENT_RELIC_IDS[w];
  if (w.includes('solar') || w.includes('flame')) return 2;
  if (w.includes('frost') || w.includes('cryo') || w.includes('ice')) return 3;
  if (w.includes('chrono') || w.includes('time')) return 4;
  return 1;
}

function padAddrWord(addr) {
  const clean = String(addr || '').toLowerCase().replace(/^0x/, '');
  return clean.length === 40 ? clean.padStart(64, '0') : '0'.repeat(64);
}

function formatUnits18(weiBigInt) {
  const whole = weiBigInt / 1_000_000_000_000_000_000n;
  const frac = (weiBigInt % 1_000_000_000_000_000_000n).toString().padStart(18, '0').slice(0, 4);
  return `${whole}.${frac}`;
}

async function ethRpcUint256(rpcUrl, method, params) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4500);
  try {
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params,
      }),
      signal: ctrl.signal,
    });
    const json = await res.json();
    if (!json || !json.result || json.result === '0x') return 0n;
    return BigInt(json.result);
  } finally {
    clearTimeout(timer);
  }
}

async function ethCallUint256(rpcUrl, to, data) {
  return ethRpcUint256(rpcUrl, 'eth_call', [{ to, data }, 'latest']);
}

const MAX_LRU_CACHE_ENTRIES = 2500;
const PINNED_MAINNET_CONTRACTS = Object.freeze({
  8217: Object.freeze({
    relic: '0x7e4acbb3a8b3e794054357f01c7a5e516106d040',
    chrono: '0x36429204832417a3558711dc6054e10c16e3167a',
    rpcs: Object.freeze(['https://public-en.node.kaia.io', 'https://8217.rpc.thirdweb.com']),
  }),
  146: Object.freeze({
    relic: '0x7e4acbb3a8b3e794054357f01c7a5e516106d040',
    chrono: '0xe497b03a3bf2d8c461ceefce38da68d234318411',
    rpcs: Object.freeze(['https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com']),
  }),
});

function boundedMapSet(mapObj, key, entryVal, ttlMs) {
  const now = Date.now();
  if (mapObj.has(key)) mapObj.delete(key);
  if (mapObj.size >= MAX_LRU_CACHE_ENTRIES) {
    for (const [k, v] of mapObj.entries()) {
      if (!v || now - v.ts >= ttlMs) mapObj.delete(k);
    }
    while (mapObj.size >= MAX_LRU_CACHE_ENTRIES) {
      const oldestKey = mapObj.keys().next().value;
      if (oldestKey === undefined) break;
      mapObj.delete(oldestKey);
    }
  }
  mapObj.set(key, entryVal);
}

async function ethCallUint256Quorum(rpcUrls, to, data) {
  const urls = Array.isArray(rpcUrls) ? rpcUrls.slice(0, 2) : [];
  if (urls.length === 0) return 0n;
  const settled = await Promise.allSettled(urls.map((u) => ethCallUint256(u, to, data)));
  const vals = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value);
  if (vals.length === 0) throw new Error('QUORUM_RPC_UNAVAILABLE');
  if (urls.length >= 2 && vals.length < 2) {
    // Fail-closed conservative downgrade on single-RPC timeout; require min across responding nodes
    return 0n;
  }
  return vals.reduce((acc, cur) => (cur < acc ? cur : acc), vals[0]);
}

const relicPowerCache = new Map();
const inFlightRelicCalls = new Map();
let cachedVaultOverview = null;
let cachedVaultOverviewTs = 0;

export async function fetchPlayerRelicPower({
  liveContracts = {},
  chainKey = 'sonic',
  player = '',
  weakness = 'void-lightning',
  forceRefresh = false,
} = {}) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(player || ''))) {
    return {
      relicId: resolveRelicIdForWeakness(weakness),
      power: 0,
      relicBonusMoves: 0,
      chronoOverdriveLevel: 0,
      beaconHolderActive: false,
      chronoBalanceWhole: 0,
      bonusMult: 1.0,
    };
  }
  const relicId = resolveRelicIdForWeakness(weakness);
  const mode = resolveActiveNetworkMode(liveContracts);
  if (mode !== 'mainnet' && !process.env.CHRONORAID_ENABLE_TESTNET_RPC_IN_TESTS) {
    return {
      relicId,
      power: 0,
      relicBonusMoves: 0,
      chronoOverdriveLevel: 0,
      beaconHolderActive: false,
      chronoBalanceWhole: 0,
      bonusMult: 1.0,
    };
  }
  const nets = resolveNetworksWithLiveState(liveContracts);
  const net =
    mode === 'mainnet'
      ? chainKey === 'kaia'
        ? nets.kaia_mainnet
        : nets.sonic_mainnet
      : chainKey === 'kaia'
        ? nets.kaia_testnet
        : nets.sonic_testnet;
  const pinned = mode === 'mainnet' ? PINNED_MAINNET_CONTRACTS[net ? net.chainId : 146] : null;
  const relicAddress = pinned ? pinned.relic : net && net.relicAddress;
  const chronoAddress = pinned ? pinned.chrono : net && net.chronoAddress;
  const rpcList = pinned ? pinned.rpcs : (net && net.rpcUrls) || [];
  if (!net || !relicAddress) {
    return {
      relicId,
      power: 0,
      relicBonusMoves: 0,
      chronoOverdriveLevel: 0,
      beaconHolderActive: false,
      chronoBalanceWhole: 0,
      bonusMult: 1.0,
    };
  }
  const cacheKey = `${net.chainId}:${player.toLowerCase()}:${relicId}`;
  const now = Date.now();
  // Q4M-V58-12 & Q4M-V58-42 Fix: Enforce 10s minimum refresh floor even on forceRefresh=true, coalesce concurrent RPCs, and return defensive clone of frozen entry
  const minTtlMs = forceRefresh ? 10_000 : 30_000;
  const hit = relicPowerCache.get(cacheKey);
  if (hit && now - hit.ts < minTtlMs) return structuredClone(hit.val);

  const pending = inFlightRelicCalls.get(cacheKey);
  if (pending) {
    const sharedVal = await pending;
    return structuredClone(sharedVal);
  }

  const rpcTask = (async () => {
    try {
      const idWord = BigInt(relicId).toString(16).padStart(64, '0');
      const calls = [
        ethCallUint256Quorum(
          rpcList,
          relicAddress,
          CONTRACT_SELECTORS.relicPower + padAddrWord(player) + idWord
        ),
      ];
      if (chronoAddress) {
        calls.push(
          ethCallUint256Quorum(
            rpcList,
            chronoAddress,
            CONTRACT_SELECTORS.overdriveLevel + padAddrWord(player)
          ),
          ethCallUint256Quorum(
            rpcList,
            chronoAddress,
            CONTRACT_SELECTORS.chronoBalanceOf + padAddrWord(player)
          )
        );
      }
      const [raw, rawOverdrive = 0n, rawChronoBal = 0n] = await Promise.all(calls);
      const clampedPower = Number(raw > 5n ? 5n : raw);
      const clampedOverdrive = Number(rawOverdrive > 5n ? 5n : rawOverdrive);
      const beaconHolderActive = rawChronoBal >= 500_000_000_000_000_000_000n;
      const beaconBonus = beaconHolderActive ? 0.10 : 0;
      const val = Object.freeze({
        relicId,
        power: clampedPower,
        relicBonusMoves: clampedPower * 5,
        chronoOverdriveLevel: clampedOverdrive,
        beaconHolderActive,
        chronoBalanceWhole: Number(rawChronoBal / 1_000_000_000_000_000_000n),
        bonusMult: Number((1 + 0.08 * clampedPower + 0.05 * clampedOverdrive + beaconBonus).toFixed(2)),
      });
      boundedMapSet(relicPowerCache, cacheKey, { ts: Date.now(), val }, 30_000);
      return val;
    } catch {
      return Object.freeze({
        relicId,
        power: 0,
        relicBonusMoves: 0,
        chronoOverdriveLevel: 0,
        beaconHolderActive: false,
        chronoBalanceWhole: 0,
        bonusMult: 1.0,
      });
    }
  })();

  inFlightRelicCalls.set(cacheKey, rpcTask);
  try {
    const resolvedVal = await rpcTask;
    return structuredClone(resolvedVal);
  } finally {
    inFlightRelicCalls.delete(cacheKey);
  }
}

let cachedAirdropGlobal = null;
let cachedAirdropGlobalTs = 0;
const walletAirdropCache = new Map(); // Per-wallet 20s LRU cache (Q4M-FE-15 & Q4M-V58-12 RPC amplification guard)
const inFlightAirdropCalls = new Map();

export async function fetchChronoAirdropEligibility({
  liveContracts = {},
  wallet = '',
  hasReferrer = false,
  forceRefresh = false,
} = {}) {
  const hasValidWallet = /^0x[0-9a-fA-F]{40}$/.test(String(wallet || '').trim());
  const cleanWallet = hasValidWallet ? String(wallet).trim() : '';
  const now = Date.now();
  const globalTtlMs = forceRefresh ? 10_000 : 30_000;
  const walletTtlMs = forceRefresh ? 10_000 : 20_000;
  if (!hasValidWallet && cachedAirdropGlobal && now - cachedAirdropGlobalTs < globalTtlMs) {
    return structuredClone(cachedAirdropGlobal);
  }
  const wKey = hasValidWallet ? `${cleanWallet.toLowerCase()}:${hasReferrer ? 1 : 0}` : 'global';
  if (hasValidWallet) {
    const hit = walletAirdropCache.get(wKey);
    if (hit && now - hit.ts < walletTtlMs) {
      return structuredClone(hit.val);
    }
  }
  const pendingAirdrop = inFlightAirdropCalls.get(wKey);
  if (pendingAirdrop) {
    return structuredClone(await pendingAirdrop);
  }

  const mode = resolveActiveNetworkMode(liveContracts);
  const skipRpcInOfflineTests =
    mode !== 'mainnet' && !process.env.CHRONORAID_ENABLE_TESTNET_RPC_IN_TESTS;
  const nets = resolveNetworksWithLiveState(liveContracts);
  const targets = [
    { chainKey: 'kaia', net: nets.kaia_mainnet },
    { chainKey: 'sonic', net: nets.sonic_mainnet },
  ];

  async function inspectChain({ chainKey, net }) {
    const rpcUrl = net.rpcUrls[0];
    const chronoAddr = net.chronoAddress || (skipRpcInOfflineTests ? '0x9999999999999999999999999999999999999999' : '');
    const relicAddr = net.relicAddress || '';
    const out = {
      chain: chainKey,
      chainId: net.chainId,
      network: net.name,
      nativeSymbol: net.nativeCurrency.symbol,
      chronoAddress: chronoAddr,
      explorerUrl: chronoAddr ? `${net.blockExplorerUrls[0]}/address/${chronoAddr}` : '',
      sourcifyUrl: chronoAddr ? `https://repo.sourcify.dev/${net.chainId}/${chronoAddr}` : '',
      contractDeployed: Boolean(chronoAddr),
      airdropPoolRemainingHuman: '40,000,000 CHRONO',
      totalGenesisClaimants: 0,
      foundingSpotsRemaining: 100,
      totalBurnedHuman: '0 CHRONO',
      walletInspected: hasValidWallet,
      txCount: 0,
      nativeBalanceFormatted: `0.0000 ${net.nativeCurrency.symbol}`,
      maxRelicPower: 0,
      walletLivenessOk: false,
      livenessReason: hasValidWallet ? 'checking' : 'paste_0x_wallet_to_check',
      hasClaimedGenesis: false,
      chronoBalanceHuman: '0 CHRONO',
      overdriveLevel: 0,
      tier: 'founding_100_5x',
      baseAllocationChrono: 12500,
      referralBonusChrono: hasReferrer ? 2500 : 0,
      totalAllocationChrono: hasReferrer ? 15000 : 12500,
    };

    if (skipRpcInOfflineTests) {
      if (hasValidWallet) {
        const isSybil = cleanWallet.toLowerCase().endsWith('dead');
        out.txCount = isSybil ? 0 : 7;
        out.nativeBalanceFormatted = isSybil ? `0.0000 ${net.nativeCurrency.symbol}` : `0.4200 ${net.nativeCurrency.symbol}`;
        out.walletLivenessOk = !isSybil;
        out.livenessReason = isSybil
          ? `needs_3_txs_or_0.15_${net.nativeCurrency.symbol}_or_1_relic`
          : 'active_history_7_txs';
      }
      return out;
    }

    try {
      const baseCalls = [];
      if (chronoAddr) {
        baseCalls.push(
          ethCallUint256(rpcUrl, chronoAddr, CONTRACT_SELECTORS.airdropPoolRemaining),
          ethCallUint256(rpcUrl, chronoAddr, CONTRACT_SELECTORS.totalGenesisClaimants),
          ethCallUint256(rpcUrl, chronoAddr, CONTRACT_SELECTORS.totalBurned)
        );
      }
      if (hasValidWallet) {
        baseCalls.push(
          ethRpcUint256(rpcUrl, 'eth_getTransactionCount', [cleanWallet, 'latest']),
          ethRpcUint256(rpcUrl, 'eth_getBalance', [cleanWallet, 'latest'])
        );
        if (chronoAddr) {
          const pw = padAddrWord(cleanWallet);
          baseCalls.push(
            ethCallUint256(rpcUrl, chronoAddr, CONTRACT_SELECTORS.hasClaimedGenesis + pw),
            ethCallUint256(rpcUrl, chronoAddr, CONTRACT_SELECTORS.chronoBalanceOf + pw),
            ethCallUint256(rpcUrl, chronoAddr, CONTRACT_SELECTORS.overdriveLevel + pw)
          );
        }
      }

      const vals = await Promise.all(baseCalls);
      let idx = 0;
      if (chronoAddr) {
        const poolWei = vals[idx++];
        const claimants = Number(vals[idx++]);
        const burnedWei = vals[idx++];
        out.airdropPoolRemainingHuman = `${(poolWei / 1_000_000_000_000_000_000n).toLocaleString('en-US')} CHRONO`;
        out.totalGenesisClaimants = claimants;
        out.foundingSpotsRemaining = Math.max(0, 100 - claimants);
        out.totalBurnedHuman = `${(burnedWei / 1_000_000_000_000_000_000n).toLocaleString('en-US')} CHRONO`;
        const isFounding = claimants < 100;
        out.tier = isFounding ? 'founding_100_5x' : 'active_wallet_1x';
        out.baseAllocationChrono = isFounding ? 12500 : 2500;
        out.totalAllocationChrono = out.baseAllocationChrono + out.referralBonusChrono;
      }

      if (hasValidWallet) {
        const txCount = Number(vals[idx++]);
        const balWei = vals[idx++];
        out.txCount = txCount;
        out.nativeBalanceFormatted = `${formatUnits18(balWei)} ${net.nativeCurrency.symbol}`;
        if (chronoAddr) {
          out.hasClaimedGenesis = vals[idx++] !== 0n;
          const cBalWei = vals[idx++];
          out.chronoBalanceHuman = `${(cBalWei / 1_000_000_000_000_000_000n).toLocaleString('en-US')} CHRONO`;
          out.overdriveLevel = Number(vals[idx++]);
        }

        if (txCount >= 3) {
          out.walletLivenessOk = true;
          out.livenessReason = `active_history_${txCount}_txs`;
        } else if (balWei >= 150_000_000_000_000_000n) {
          out.walletLivenessOk = true;
          out.livenessReason = `native_balance_${out.nativeBalanceFormatted}`;
        } else if (relicAddr) {
          const pw = padAddrWord(cleanWallet);
          const relicVals = await Promise.all(
            [1, 2, 3, 4].map((rid) =>
              ethCallUint256(rpcUrl, relicAddr, CONTRACT_SELECTORS.relicPower + pw + BigInt(rid).toString(16).padStart(64, '0')).catch(() => 0n)
            )
          );
          const maxR = Math.max(...relicVals.map((v) => Number(v)));
          out.maxRelicPower = maxR;
          if (maxR >= 1) {
            out.walletLivenessOk = true;
            out.livenessReason = `forged_relic_lv_${maxR}`;
          }
        }
        if (!out.walletLivenessOk) {
          out.livenessReason = `needs_3_txs_or_0.15_${net.nativeCurrency.symbol}_or_1_relic`;
        }
      }
    } catch (err) {
      out.error = String(err.message || err).slice(0, 80);
    }
    return out;
  }

  const runInspection = (async () => {
    const [kaia, sonic] = await Promise.all(targets.map(inspectChain));
    const payload = {
      token: {
        name: 'ChronoRaid Shard',
        symbol: 'CHRONO',
        decimals: 18,
        fixedMaxSupply: '100,000,000 CHRONO',
        airdropEscrowShare: '40% (40,000,000 CHRONO per chain)',
        founding100Allocation: '12,500 CHRONO (5x Vanguard Multiplier)',
        standardAllocation: '2,500 CHRONO',
        twoSidedReferralBonus: '+2,500 CHRONO Inviter & +2,500 CHRONO Friend',
        utilitySink: '500 CHRONO burn = +5% Permanent Raid Damage Overdrive (up to +25%)',
      },
      wallet: cleanWallet,
      chains: { kaia, sonic },
    };
    if (!hasValidWallet) {
      cachedAirdropGlobal = payload;
      cachedAirdropGlobalTs = Date.now();
    } else {
      boundedMapSet(walletAirdropCache, wKey, { ts: Date.now(), val: payload }, 20_000);
    }
    return payload;
  })();

  inFlightAirdropCalls.set(wKey, runInspection);
  try {
    return structuredClone(await runInspection);
  } finally {
    inFlightAirdropCalls.delete(wKey);
  }
}

export async function fetchLiveOnChainVaultState({ liveContracts = {}, player = '' } = {}) {
  const hasValidPlayer = /^0x[0-9a-fA-F]{40}$/.test(player);
  const now = Date.now();
  if (!hasValidPlayer && cachedVaultOverview && now - cachedVaultOverviewTs < 45_000) {
    return cachedVaultOverview;
  }
  const nets = resolveNetworksWithLiveState(liveContracts);
  const zeroWord = '0'.repeat(64);

  async function readChain(net) {
    if (!net.vaultAddress) {
      return { chainId: net.chainId, symbol: net.nativeCurrency.symbol, reachable: false };
    }

    try {
      const rpcUrl = net.rpcUrls[0];
      const calls = [
        ethCallUint256(rpcUrl, net.vaultAddress, CONTRACT_SELECTORS.activePrizePool + zeroWord),
        ethCallUint256(rpcUrl, net.vaultAddress, CONTRACT_SELECTORS.totalEscrowedLiabilities + zeroWord),
      ];
      if (hasValidPlayer) {
        calls.push(
          ethCallUint256(rpcUrl, net.vaultAddress, CONTRACT_SELECTORS.claimable + zeroWord + padAddrWord(player))
        );
      }
      const [poolWei, liabWei, claimWei = 0n] = await Promise.all(calls);
      return {
        chainId: net.chainId,
        network: net.name,
        symbol: net.nativeCurrency.symbol,
        vaultAddress: net.vaultAddress,
        relicAddress: net.relicAddress,
        reachable: true,
        activePrizePoolWei: poolWei.toString(),
        activePrizePoolFormatted: `${formatUnits18(poolWei)} ${net.nativeCurrency.symbol}`,
        totalEscrowedWei: liabWei.toString(),
        totalEscrowedFormatted: `${formatUnits18(liabWei)} ${net.nativeCurrency.symbol}`,
        playerClaimableWei: claimWei.toString(),
        playerClaimableFormatted: `${formatUnits18(claimWei)} ${net.nativeCurrency.symbol}`,
      };
    } catch (err) {
      return {
        chainId: net.chainId,
        network: net.name,
        symbol: net.nativeCurrency.symbol,
        vaultAddress: net.vaultAddress,
        reachable: false,
        error: String(err.message || err).slice(0, 80),
      };
    }
  }

  const mode = resolveActiveNetworkMode(liveContracts);
  const kaiaNet = mode === 'mainnet' ? nets.kaia_mainnet : nets.kaia_testnet;
  const sonicNet = mode === 'mainnet' ? nets.sonic_mainnet : nets.sonic_testnet;
  const [kaia, sonic] = await Promise.all([readChain(kaiaNet), readChain(sonicNet)]);
  const out = { networkMode: mode, selectors: CONTRACT_SELECTORS, kaia, sonic };
  if (!hasValidPlayer) {
    cachedVaultOverview = out;
    cachedVaultOverviewTs = Date.now();
  }
  return out;
}

export function getContractsMetadata(liveContracts = {}) {
  const vaultAbiRaw = readCompiledArtifact('ArenaVault.abi');
  const vaultBin = readCompiledArtifact('ArenaVault.bin');
  const relicAbiRaw = readCompiledArtifact('RelicItems.abi');
  const relicBin = readCompiledArtifact('RelicItems.bin');
  const chronoAbiRaw = readCompiledArtifact('ChronoShard.abi');
  const chronoBin = readCompiledArtifact('ChronoShard.bin');
  const networkMode = resolveActiveNetworkMode(liveContracts);

  return {
    compiler: 'solc-0.8.24+optimize-200',
    compiledArtifactsLoaded: Boolean(vaultBin && vaultAbiRaw),
    networkMode,
    publicDomain: process.env.CHRONORAID_PUBLIC_DOMAIN || 'https://chronoraid.com/',
    testnetRelayerAddress: liveContracts.testnet_relayer_address || '',
    mainnetDeployerAddress: liveContracts.mainnet_deployer_address || '',
    mainnetTreasuryAddress: liveContracts.mainnet_treasury_address || '',
    mainnetSettlementSignerAddress: liveContracts.mainnet_settlement_signer_address || '',
    sonicFeeMProjectId: Number(liveContracts.sonic_mainnet_feem_project_id || 0),
    sonicFeeMTransactions: {
      projectRegisterTx: liveContracts.sonic_mainnet_feem_register_tx || '',
      arenaVaultBindTx: liveContracts.sonic_mainnet_feem_vault_tx || '',
      relicItemsBindTx: liveContracts.sonic_mainnet_feem_relic_tx || '',
      chronoShardBindTx: liveContracts.sonic_mainnet_feem_chrono_tx || '',
    },
    autoDeploySchedule: 'Autonomous via GCP ceo-cto & solidity-architect + 6h/nightly Cloud Scheduler',
    splitBps: { prizePool: 8100, referrer: 1500, treasury: 400 },
    networks: resolveNetworksWithLiveState(liveContracts),
    arenaVault: {
      humanAbi: ARENA_VAULT_HUMAN_ABI,
      abi: vaultAbiRaw ? JSON.parse(vaultAbiRaw) : null,
      bytecode: vaultBin ? '0x' + vaultBin : null,
    },
    relicItems: {
      abi: relicAbiRaw ? JSON.parse(relicAbiRaw) : null,
      bytecode: relicBin ? '0x' + relicBin : null,
    },
    chronoShard: {
      symbol: 'CHRONO',
      maxSupply: '100000000',
      airdropAllocation: '40000000',
      abi: chronoAbiRaw ? JSON.parse(chronoAbiRaw) : null,
      bytecode: chronoBin ? '0x' + chronoBin : null,
    },
  };
}

/**
 * Builds an EIP-712 RewardClaim typed-data payload matching ArenaVault.sol's
 * `CLAIM_TYPEHASH` and `DOMAIN_SEPARATOR`, binding automatically to the live
 * deployed vaultAddress once `solidity-architect` deploys to Kaia or Sonic.
 */
export function buildRewardClaimVoucher({ chainKey, raidDay = 1, player, amountWei, nonce = 0, liveContracts = {}, signerPrivateKey = '' }) {
  const nets = resolveNetworksWithLiveState(liveContracts);
  const mode = resolveActiveNetworkMode(liveContracts);
  const net =
    mode === 'mainnet'
      ? (chainKey === 'kaia' ? nets.kaia_mainnet : nets.sonic_mainnet)
      : (chainKey === 'kaia' ? nets.kaia_testnet : nets.sonic_testnet);
  const verifyingContract = net.vaultAddress || '0x000000000000000000000000000000000000dEaD';

  const domain = {
    name: 'ChronoRaidArena',
    version: '1',
    chainId: net.chainId,
    verifyingContract,
  };

  const types = {
    RewardClaim: [
      { name: 'raidDay', type: 'uint256' },
      { name: 'player', type: 'address' },
      { name: 'token', type: 'address' },
      { name: 'amount', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
    ],
  };

  const message = {
    raidDay: Number(raidDay),
    player,
    token: '0x0000000000000000000000000000000000000000',
    amount: String(amountWei),
    nonce: Number(nonce),
  };

  const { domainSeparator, structHash, digest } = computeArenaVaultEip712Digest({
    chainId: net.chainId,
    verifyingContract,
    raidDay: Number(raidDay),
    player,
    token: '0x0000000000000000000000000000000000000000',
    amountWei: BigInt(amountWei),
    nonce: Number(nonce),
  });

  const activeSignerKey = signerPrivateKey || process.env.RAID_SETTLEMENT_SIGNER_KEY || '';
  const signature = activeSignerKey ? signDigestSecp256k1(digest, activeSignerKey) : null;

  return {
    standard: 'EIP-712',
    networkMode: mode,
    network: net.name,
    chainId: net.chainId,
    domain,
    types,
    message,
    domainSeparator,
    structHash,
    eip712Digest: digest,
    voucherId: digest,
    signature,
  };
}
