# Security Policy & Dual-AI Audit Attestations (`ChronosLabs`)

## 1. Independent Dual-AI Full-Stack Security Audit (`v043` → `v048`)

ChronoRaid Arena has undergone two independent AI security audit cycles plus **10,000-run Foundry invariant fuzzing**:

1. **Alibaba `qwen4-max` Full-Stack Audit & Post-Fix Re-Verification (`229,564` Reasoning Characters):**
   - **Smart Contracts & Backend Verifier (`32 / 32` Findings Remediated & Verified):** DashScope Completion `chatcmpl-3292fd10-28e9-9dd5-9f89-5fdbdc66949d` — **`PASS_WITH_NOTES` (`0` Critical, `0` High remaining)**.
   - **Frontend, Wallet-UX & SSR Engine (`23 / 23` Findings Remediated & Verified):** DashScope Completion `chatcmpl-6007eb1e-98f2-910a-bf1a-525d2435f570` — **`PASS_WITH_NOTES` (`0` Critical, `0` High remaining)**.
2. **Google Gemini Adversarial Security Auditor (`read_only_enforced: true`):**
   - Continuous CI blocking gate plus scheduled 4-hourly solvency and endpoint audits.
3. **Public 16-Page Formal Security Audit Report (`0` CAPTCHA):**
   - **PDF:** https://chronoraid.com/security-audit.pdf
   - **Web Report:** https://chronoraid.com/audit

## 2. Explicit Player Safety & Trust Boundaries

- **Zero Token Approvals for Airdrop Claims:** Neither `ChronoShard.claimGenesisDrop(...)` nor the `0-Wallet-Connect` Gasless Push flow ever requests `approve()`, `permit()`, or `setApprovalForAll()` on user tokens.
- **Non-Custodial User Balances:** Once `$CHRONO` is claimed or dispersed into a user's wallet, `ChronoShard.sol` contains **zero** admin clawback, blacklist, freeze, or arbitrary burn functions over user balances.
- **Pool Signer Disclosure:** Unclaimed reward pools (`ArenaVault.activePrizePool` and `ChronoShard.airdropPoolRemaining`) are released via EIP-712 vouchers signed by ChronosLabs' IAM-isolated settlement signer (`owner` can rotate signers exclusively for key-compromise recovery).
- **Zero-Dependency Web Engine:** `services/engine/` uses 100% Node.js 22 built-in modules (`0` third-party `npm` runtime packages), eliminating third-party supply-chain compromises.

## 3. Responsible Vulnerability Disclosure

If you discover a security vulnerability in any ChronoRaid Arena smart contract or web service, please report it privately to:

- **Email:** `chronoslabs.ops@proton.me`

Please include reproduction steps, affected contract address or endpoint, and impact assessment. ChronosLabs acknowledges valid reports within 24 hours.
