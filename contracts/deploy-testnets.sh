#!/usr/bin/env bash
# ============================================================================
# ChronoRaid Arena — Human-Signed Dual-Chain Testnet Deployment Helper
# Deploys ArenaVault.sol & RelicItems.sol to Kaia Kairos (1001) & Sonic Blaze (57054)
# using Foundry encrypted keystore (`--account`), then binds addresses to Cloud Run.
# ============================================================================
set -euo pipefail

: "${FOUNDER_TREASURY_ADDRESS:?Set FOUNDER_TREASURY_ADDRESS (0x...)}"
: "${RAID_SETTLEMENT_SIGNER_ADDRESS:?Set RAID_SETTLEMENT_SIGNER_ADDRESS (0x...)}"
KEYSTORE_ACCOUNT="${FOUNDRY_ACCOUNT:-founder-keystore}"
GCP_PROJECT="${GCP_PROJECT_ID:-chronoraid-arena}"
GCP_REGION="${GCP_REGION:-asia-northeast1}"

cd "$(dirname "$0")"

echo "==> [1/2] Deploying ArenaVault & RelicItems to Kaia Kairos Testnet (chainId 1001)..."
forge script script/DeployDualChain.s.sol:DeployDualChain \
  --rpc-url https://public-en-kairos.node.kaia.io \
  --account "${KEYSTORE_ACCOUNT}" \
  --broadcast

echo "==> [2/2] Deploying ArenaVault & RelicItems to Sonic Testnet (chainId 14601)..."
forge script script/DeployDualChain.s.sol:DeployDualChain \
  --rpc-url https://rpc.testnet.soniclabs.com \
  --account "${KEYSTORE_ACCOUNT}" \
  --broadcast

echo "==> After deployment, bind live contract addresses onto Tokyo Cloud Run:"
echo "gcloud run services update chronoraid-engine --region=${GCP_REGION} --project=${GCP_PROJECT} --update-env-vars=KAIA_ARENA_VAULT_ADDRESS=<KAIA_VAULT>,SONIC_ARENA_VAULT_ADDRESS=<SONIC_VAULT>"
