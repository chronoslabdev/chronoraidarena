#!/usr/bin/env bash
# ============================================================================
# ChronoRaid Arena — Sonic Mainnet 90% Fee Monetization (FeeM) Auto-Verifier
#
# Calls `registerMe(uint256 feeMProjectId)` on both `ArenaVault` and `RelicItems`
# on Sonic Mainnet (chainId 146) after obtaining your Project ID at:
#   https://feem.soniclabs.com
# ============================================================================
set -euo pipefail

: "${SONIC_FEEM_PROJECT_ID:?Set SONIC_FEEM_PROJECT_ID from https://feem.soniclabs.com}"
: "${SONIC_MAINNET_VAULT_ADDRESS:?Set SONIC_MAINNET_VAULT_ADDRESS (0x...)}"
: "${SONIC_MAINNET_RELIC_ADDRESS:?Set SONIC_MAINNET_RELIC_ADDRESS (0x...)}"

RPC_URL="${SONIC_MAINNET_RPC_URL:-https://rpc.soniclabs.com}"

SIGNER_FLAGS=()
if [[ "${USE_LEDGER:-0}" == "1" ]]; then
  SIGNER_FLAGS=(--ledger)
else
  SIGNER_FLAGS=(--account "${FOUNDRY_ACCOUNT:-chronoslabs-mainnet}")
fi

echo "==> Registering ArenaVault (${SONIC_MAINNET_VAULT_ADDRESS}) with Sonic FeeM Project #${SONIC_FEEM_PROJECT_ID}..."
cast send "${SONIC_MAINNET_VAULT_ADDRESS}" "registerMe(uint256)" "${SONIC_FEEM_PROJECT_ID}" \
  --rpc-url "${RPC_URL}" "${SIGNER_FLAGS[@]}"

echo "==> Registering RelicItems (${SONIC_MAINNET_RELIC_ADDRESS}) with Sonic FeeM Project #${SONIC_FEEM_PROJECT_ID}..."
cast send "${SONIC_MAINNET_RELIC_ADDRESS}" "registerMe(uint256)" "${SONIC_FEEM_PROJECT_ID}" \
  --rpc-url "${RPC_URL}" "${SIGNER_FLAGS[@]}"

echo "✓ Both contracts self-registered with Sonic FeeM (0xDC2B0D2Dd2b7759D97D50db4eabDC36973110830) for 90% gas rebates!"
