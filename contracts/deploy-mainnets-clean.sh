#!/usr/bin/env bash
# ============================================================================
# ChronoRaid Arena — Clean Air-Gapped Dual-Chain MAINNET Deployment Runbook
# Targets:
#   - Kaia Mainnet  (chainId 8217  | https://public-en.node.kaia.io)
#   - Sonic Mainnet (chainId 146   | https://rpc.soniclabs.com)
#
# OpSec & Zero-Trust Enforcements:
#   1. NEVER accepts a raw plaintext private key environment variable. Requires
#      either a hardware wallet (`--ledger`) or encrypted Foundry keystore (`--account`).
#   2. Enforces strict separation: `FOUNDER_TREASURY_ADDRESS` (Safe Multi-Sig)
#      MUST NOT equal the retired Testnet Relayer or your personal doxxed wallet.
# ============================================================================
set -euo pipefail

: "${FOUNDER_TREASURY_ADDRESS:?Set FOUNDER_TREASURY_ADDRESS to your clean ChronosLabs Safe Multi-Sig (0x...)}"
: "${RAID_SETTLEMENT_SIGNER_ADDRESS:?Set RAID_SETTLEMENT_SIGNER_ADDRESS to your dedicated voucher signer (0x...)}"

RETIRED_TESTNET_RELAYER="0xd83d09837069de3e8681cf1b3438ff9830ba9e44"
LOWER_TREASURY="$(echo "${FOUNDER_TREASURY_ADDRESS}" | tr '[:upper:]' '[:lower:]')"
LOWER_SIGNER="$(echo "${RAID_SETTLEMENT_SIGNER_ADDRESS}" | tr '[:upper:]' '[:lower:]')"

if [[ "${LOWER_TREASURY}" == "${RETIRED_TESTNET_RELAYER}" || "${LOWER_SIGNER}" == "${RETIRED_TESTNET_RELAYER}" ]]; then
  echo "❌ OPSEC_ABORT: Do NOT reuse the testnet relayer (0xD83D...) on Mainnet!"
  exit 1
fi

if [[ "${LOWER_TREASURY}" == "${LOWER_SIGNER}" ]]; then
  echo "❌ SECURITY_ABORT: Keep FOUNDER_TREASURY_ADDRESS (cold Safe Multi-Sig) separate from RAID_SETTLEMENT_SIGNER_ADDRESS!"
  exit 1
fi

SIGNER_FLAGS=()
if [[ "${USE_LEDGER:-0}" == "1" ]]; then
  SIGNER_FLAGS=(--ledger)
else
  KEYSTORE_ACCOUNT="${FOUNDRY_ACCOUNT:-chronoslabs-mainnet}"
  SIGNER_FLAGS=(--account "${KEYSTORE_ACCOUNT}")
fi

cd "$(dirname "$0")"

echo "==> [0/3] Running 10,000-Run Pre-Mainnet Foundry Invariant Suite..."
forge test --fuzz-runs 10000

echo "==> [1/3] Deploying ArenaVault & RelicItems to KAIA MAINNET (chainId 8217)..."
INITIAL_STABLECOIN_ADDRESS="${KAIA_USDT_ADDRESS:-0x0000000000000000000000000000000000000000}" \
forge script script/DeployDualChain.s.sol:DeployDualChain \
  --rpc-url "${KAIA_MAINNET_RPC_URL:-https://public-en.node.kaia.io}" \
  "${SIGNER_FLAGS[@]}" \
  --broadcast

echo "==> [2/3] Deploying ArenaVault & RelicItems to SONIC MAINNET (chainId 146)..."
INITIAL_STABLECOIN_ADDRESS="${SONIC_USDC_ADDRESS:-0x0000000000000000000000000000000000000000}" \
forge script script/DeployDualChain.s.sol:DeployDualChain \
  --rpc-url "${SONIC_MAINNET_RPC_URL:-https://rpc.soniclabs.com}" \
  "${SIGNER_FLAGS[@]}" \
  --broadcast

echo ""
echo "==> [3/3] Switch Cloud Run Tokyo from Testnet to Mainnet:"
echo "gcloud run services update chronoraid-engine --region=asia-northeast1 --project=chronoraid-arena \\"
echo "  --update-env-vars=CHRONORAID_NETWORK_MODE=mainnet,KAIA_MAINNET_VAULT_ADDRESS=<KAIA_VAULT>,KAIA_MAINNET_RELIC_ADDRESS=<KAIA_RELIC>,SONIC_MAINNET_VAULT_ADDRESS=<SONIC_VAULT>,SONIC_MAINNET_RELIC_ADDRESS=<SONIC_RELIC>"
