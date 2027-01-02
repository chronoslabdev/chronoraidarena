#!/bin/sh
# ============================================================================
# ChronoRaid Arena — POSIX-Compatible Zero-PII, Secret & Studio OpSec Gate
# Ensures no personal usernames, host paths (/Users/...), personal emails,
# API tokens, or private keys ever appear in tracked or exported source files.
# Compatible with both POSIX `sh` (Alpine / GitHub Actions CI) and `bash`.
# ============================================================================
set -eu

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Remove local Python bytecode caches that embed absolute host paths
find "${ROOT_DIR}" -type d -name "__pycache__" -exec rm -rf {} + 2>/dev/null || true
find "${ROOT_DIR}" -type f -name "*.pyc" -delete 2>/dev/null || true

# 1. Scan for accidental host home-directory paths, personal emails, or leaked API tokens/keys
PII_PATTERN='/Users/|/home/|@gmail\.com|borderless|ghp_[A-Za-z0-9]{25,}|github_pat_[A-Za-z0-9_]{30,}|sk-[A-Za-z0-9_-]{24,}|AIza[0-9A-Za-z_-]{35}|[0-9]{8,10}:AA[A-Za-z0-9_-]{32,36}|ya29\.[0-9A-Za-z_-]{20,}|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY'

MATCHES="$(grep -rnI \
  --exclude="verify-zero-pii.sh" \
  --exclude="export-public-github-repo.sh" \
  --exclude-dir=".git" \
  --exclude-dir="node_modules" \
  -E "${PII_PATTERN}" \
  "${ROOT_DIR}" || true)"

if [ -n "${MATCHES}" ]; then
  echo "❌ OPSEC_GATE_FAILED: Potential personal path, email, or secret detected:"
  echo "${MATCHES}"
  exit 1
fi

# 2. In public open-source exports (where cloudbuild.yaml is absent), also block internal GCP hostnames
if [ ! -f "${ROOT_DIR}/cloudbuild.yaml" ]; then
  HOST_MATCHES="$(grep -rnI \
    --exclude="verify-zero-pii.sh" \
    --exclude-dir=".git" \
    --exclude-dir="node_modules" \
    -E '\.(run\.app|cloudfunctions\.net)\b' \
    "${ROOT_DIR}" || true)"
  if [ -n "${HOST_MATCHES}" ]; then
    echo "❌ OPSEC_GATE_FAILED: Unscrubbed internal Cloud Run hostname or project number detected:"
    echo "${HOST_MATCHES}"
    exit 1
  fi
fi

echo "✓ OPSEC_GATE_PASSED: Zero personal paths, names, secrets, or internal hostnames in repository."
