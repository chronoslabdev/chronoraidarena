# Security Policy & Dual-AI Audit Attestations (`ChronosLabs`)

## 1. Independent Dual-AI Full-Stack Security Audit (`v0.43.0` → `v0.58.0`)

ChronoRaid Arena has undergone **8 live Alibaba `qwen4-max` deep-reasoning audit & post-fix re-verification passes (`477,573` reasoning characters, `156 / 156` findings verified)** alongside **Google Gemini Security Auditor** and **10,000-run Foundry invariant fuzzing (`11 / 11` tests passing)**:

1. **Alibaba `qwen4-max` Full-Stack & Delta Post-Fix Verification (`0` Critical, `0` High Remaining):**
   - **Smart Contracts & Backend Verifier (`32 / 32` Verified):** DashScope Completion `chatcmpl-3292fd10-28e9-9dd5-9f89-5fdbdc66949d` — **`PASS_WITH_NOTES`**.
   - **Frontend, Wallet-UX & SSR Engine (`23 / 23` Verified):** DashScope Completion `chatcmpl-6007eb1e-98f2-910a-bf1a-525d2435f570` — **`PASS_WITH_NOTES`**.
   - **`v052` Delta Audit — Disperser, HMAC Gasless Relay, Armory/Streak/WebAudio & GitHub OpSec (`52 / 52` Verified):** DashScope Completion `chatcmpl-347469e6-a4f3-96dc-8351-76e386cb6214` (initial `chatcmpl-b544dec2-6b95-9288-b26a-9241adcbded4`) — **`PASS_WITH_NOTES`**.
   - **`v058` Delta Audit — First-Blood Native Push, Verified Relic `+5` Refill, Nonce-Guarded TG Relay, Multi-Agent RL Policy Engine & CLI Sandbox (`49 / 49` Verified):** DashScope Completion `chatcmpl-08479d88-aca3-9699-8fef-bf17e2be2b2e` (initial `chatcmpl-ad33f20a-68f7-9f41-8bba-2eabb32dba73`) — **`PASS_WITH_NOTES`**.
2. **Google Gemini Adversarial Security Auditor (`read_only_enforced: true`):**
   - Continuous CI blocking gate plus scheduled 4-hourly solvency and endpoint audits.
3. **Public 33-Page Formal Security Audit Report (`0` CAPTCHA):**
   - **PDF:** https://chronoraid.com/security-audit.pdf (and [docs/ChronoRaid-Arena-Dual-AI-Security-Audit.pdf](./docs/ChronoRaid-Arena-Dual-AI-Security-Audit.pdf))
   - **Web Report:** https://chronoraid.com/audit

## 2. Explicit Player Safety & Trust Boundaries

- **Zero Token Approvals for Airdrop Claims:** Neither `ChronoShard.claimGenesisDrop(...)` nor the `0-Wallet-Connect` Gasless Push flow ever requests `approve()`, `permit()`, or `setApprovalForAll()` on user tokens.
- **Non-Custodial User Balances:** Once `$CHRONO` is claimed or dispersed into a user's wallet, `ChronoShard.sol` contains **zero** admin clawback, blacklist, freeze, or arbitrary burn functions over user balances.
- **Pool Signer & Relay Disclosure:** Unclaimed reward pools (`ArenaVault.activePrizePool` and `ChronoShard.airdropPoolRemaining`) are released via EIP-712 vouchers or HMAC-authenticated isolated relay workers with existence-based Top-3 idempotency, unified cross-chain gasless claim markers, and fail-closed multi-RPC quorum checks.
- **Zero-Dependency Web Engine:** `services/engine/` uses 100% Node.js 22 built-in modules (`0` third-party `npm` runtime packages), eliminating third-party supply-chain compromises.

## 3. Responsible Vulnerability Disclosure

If you discover a security vulnerability in any ChronoRaid Arena smart contract or web service, please report it privately to:

- **Email:** `chronoslabs.ops@proton.me`

Please include reproduction steps, affected contract address or endpoint, and impact assessment. ChronosLabs acknowledges valid reports within 24 hours.
