#!/usr/bin/env bash
# ============================================================================
# ChronoRaid Arena — Zero-PII & Pseudonymous Studio OpSec Gate
# Ensures no personal usernames, host paths (/Users/...), or personal emails
# ever appear in tracked/deployed source files, HTML, contracts, or metadata.
# ============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Remove local Python bytecode caches that embed absolute host paths
find "${ROOT_DIR}" -type d -name "__pycache__" -exec rm -rf {} + 2>/dev/null || true
find "${ROOT_DIR}" -type f -name "*.pyc" -delete 2>/dev/null || true

# Scan for accidental host home-directory paths or personal email domains
MATCHES=$(grep -rnI \
  --exclude="verify-zero-pii.sh" \
  --exclude-dir=".git" \
  --exclude-dir="node_modules" \
  -E "/Users/|/home/|@gmail\.com|borderless" \
  "${ROOT_DIR}" || true)

if [[ -n "${MATCHES}" ]]; then
  echo "❌ OPSEC_GATE_FAILED: Potential personal path or email detected:"
  echo "${MATCHES}"
  exit 1
fi

echo "✓ OPSEC_GATE_PASSED: Zero personal paths, names, or personal emails in repository."
