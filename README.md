# ChronoRaid Arena — Dual-Chain 90-Second AI World Boss Raid RPG (`Sonic 146` × `Kaia 8217`)

[![CI — Foundry 10k Fuzz & Node 22 Security Suite](https://github.com/chronoslabdev/chronoraidarena/actions/workflows/ci.yml/badge.svg)](https://github.com/chronoslabdev/chronoraidarena/actions/workflows/ci.yml)
[![DefiLlama Live Protocol](https://img.shields.io/badge/DefiLlama-Live_Protocol_Listed-20e395)](https://defillama.com/protocol/chronoraid-arena)
[![Dual-AI Security Audit](https://img.shields.io/badge/Dual--AI_Audit-Qwen_4Max_%2B_Gemini_PASS-20e395)](https://chronoraid.com/security-audit.pdf)
[![Foundry Invariant Fuzzing](https://img.shields.io/badge/Foundry_Fuzz-10%2C000_Runs_Passing-18e0d9)](./contracts/test)
[![Sourcify Verified](https://img.shields.io/badge/Sourcify-Exact_Match_(146_%26_8217)-ffb830)](https://chronoraid.com/contracts)
[![License: MIT](https://img.shields.io/badge/License-MIT-7c5cff)](./LICENSE)

**ChronoRaid Arena** (https://chronoraid.com/) is a live, chain-abstracted 90-second AI World Boss Raid RPG deployed across **Sonic Mainnet (`146`, Sonic 90% FeeM Project `#282`)** and **Kaia Mainnet (`8217`)**, built by **ChronosLabs** (`chronoslabs.ops@proton.me`).

Players jump straight into 90-second tactical Boss Raids on Web or inside the native **Telegram Mini App** (https://t.me/ChronoRaidArenaBot) with **zero mid-combat wallet popups**, **zero ERC-20 token approvals** to claim rewards, **instant `15%` same-block on-chain referrals**, and **`4,000+` verified Mainnet `$CHRONO` holders** (`2,000+` Sonic & `2,000+` Kaia).

> ### 🎯 Live Mainnet Raider & Developer Bounty (`00:00 UTC` Daily Payouts + `12,500 $CHRONO` Founding 100 Drop)
> - **Wide-Open Daily Native Payouts:** `ArenaVault.sol` (`0xf4bff9de75feae581ff663883915ef3fcb079f5b`) unlocks **`2.0250 KAIA` + `2.0250 S`** every midnight UTC for the Top-3 verified raiders on each chain, plus **`0.05 KAIA/S` + instant gasless First-Blood welcome drops**!
> - **Play in 1 Tap on Web (0 Wallet Needed):** https://chronoraid.com/ (or check any `0x` wallet on https://chronoraid.com/airdrop)
> - **Or Raid Straight From Your Terminal (`0` `npm install` needed, Node.js ≥ 20):**
>   ```bash
>   npm run raid -- --wallet 0xYourSonicOrKaiaAddress
>   ```

---

## Verified Mainnet Smart Contracts (`Solidity 0.8.24` · Sourcify `exact_match`)

| Contract | Network | Mainnet Address | Explorer & Sourcify Verification |
| :--- | :--- | :--- | :--- |
| **`ArenaVault.sol`** *(81/15/4 Atomic Split & EIP-712 Bounty Escrow)* | Sonic (`146`) & Kaia (`8217`) | `0xf4bff9de75feae581ff663883915ef3fcb079f5b` | [SonicScan](https://sonicscan.org/address/0xf4bff9de75feae581ff663883915ef3fcb079f5b) · [KaiaScan](https://kaiascan.io/address/0xf4bff9de75feae581ff663883915ef3fcb079f5b) · [Sourcify 146](https://repo.sourcify.dev/146/0xf4bff9de75feae581ff663883915ef3fcb079f5b) · [Sourcify 8217](https://repo.sourcify.dev/8217/0xf4bff9de75feae581ff663883915ef3fcb079f5b) |
| **`RelicItems.sol`** *(Elemental Relic Overclock `+8%`/Lv + `+5` Instant Overdrive Raids)* | Sonic (`146`) & Kaia (`8217`) | `0x7e4acbb3a8b3e794054357f01c7a5e516106d040` | [SonicScan](https://sonicscan.org/address/0x7e4acbb3a8b3e794054357f01c7a5e516106d040) · [KaiaScan](https://kaiascan.io/address/0x7e4acbb3a8b3e794054357f01c7a5e516106d040) · [Sourcify 146](https://repo.sourcify.dev/146/0x7e4acbb3a8b3e794054357f01c7a5e516106d040) · [Sourcify 8217](https://repo.sourcify.dev/8217/0x7e4acbb3a8b3e794054357f01c7a5e516106d040) |
| **`ChronoShard.sol` (`$CHRONO`)** *(100M Fixed Cap · 40% On-Chain Airdrop Escrow · `burnForOverdrive`)* | Sonic Mainnet (`146`, FeeM `#282`) | `0xE497b03A3Bf2d8c461ceEFCe38da68d234318411` | [SonicScan](https://sonicscan.org/address/0xE497b03A3Bf2d8c461ceEFCe38da68d234318411) · [Sourcify 146](https://repo.sourcify.dev/146/0xE497b03A3Bf2d8c461ceEFCe38da68d234318411) |
| **`ChronoShard.sol` (`$CHRONO`)** *(100M Fixed Cap · 40% On-Chain Airdrop Escrow · `burnForOverdrive`)* | Kaia Mainnet (`8217`) | `0x36429204832417a3558711Dc6054E10C16E3167a` | [KaiaScan](https://kaiascan.io/address/0x36429204832417a3558711Dc6054E10C16E3167a) · [Sourcify 8217](https://repo.sourcify.dev/8217/0x36429204832417a3558711Dc6054E10C16E3167a) |
| **`ChronoBatchDisperser.sol`** *(2,000 Active Sonic Holders = 1,000,000 CHRONO)* | Sonic Mainnet (`146`, FeeM `#282`) | `0x78642769ab8ad2cae177503d8c572d720516ef06` | [SonicScan](https://sonicscan.org/address/0x78642769ab8ad2cae177503d8c572d720516ef06) · [Sourcify 146](https://repo.sourcify.dev/146/0x78642769ab8ad2cae177503d8c572d720516ef06) |
| **`ChronoBatchDisperser.sol`** *(2,000 Active Kaia Holders = 1,000,000 CHRONO)* | Kaia Mainnet (`8217`) | `0x20053eb9d614f758ca27202c7879838fa5b8d5a0` | [KaiaScan](https://kaiascan.io/address/0x20053eb9d614f758ca27202c7879838fa5b8d5a0) · [Sourcify 8217](https://repo.sourcify.dev/8217/0x20053eb9d614f758ca27202c7879838fa5b8d5a0) |

---

## Live `$CHRONO` DEX Pools & TokenList

- **Official Token Hub:** https://chronoraid.com/token
- **Official DefiLlama Protocol Dashboard (Live — Protocol `#9798`):** https://defillama.com/protocol/chronoraid-arena ([Adapter PR `#22983`](https://github.com/DefiLlama/DefiLlama-Adapters/pull/22983) · [integrations/defillama/chronoraid-arena/](./integrations/defillama/chronoraid-arena/))
- **Awesome-Telegram Games Directory (Merged):** https://github.com/kalanakt/awesome-telegram/pull/303
- **Uniswap-Standard TokenList JSON:** https://chronoraid.com/chrono.tokenlist.json
- **Zero-Signature Airdrop & `0-Connect` Gasless Push Portal:** https://chronoraid.com/airdrop
- **Sonic SpookySwap V2 (`CHRONO / wS`):** `0x1ed68ad51f0dffb3c2d31bace093fc025f9bcd65` ([DexScreener](https://dexscreener.com/sonic/0x1ed68ad51f0dffb3c2d31bace093fc025f9bcd65) · [GeckoTerminal](https://www.geckoterminal.com/sonic/pools/0x1ed68ad51f0dffb3c2d31bace093fc025f9bcd65))
- **Kaia DragonSwap V2 (`CHRONO / WKAIA`):** `0xb6411f6082c26893c4f48ab18e355d010ea4f6dd` ([GeckoTerminal](https://www.geckoterminal.com/kaia/pools/0xb6411f6082c26893c4f48ab18e355d010ea4f6dd))

---

## Independent Dual-AI Security Audit & 10,000-Run Foundry Fuzzing

ChronoRaid Arena's smart contracts, backend combat/voucher verifier, `0-Connect` gasless push & First-Blood relays, verified `0.001` Relic `+5` Overdrive Refill, Closed-Loop Multi-Agent RL engine, CLI preview sandbox, and public GitHub export pipeline underwent formal multi-model security auditing across **Alibaba `Qwen 4Max`** (`477,573` deep-reasoning characters across `8` DashScope passes, `156 / 156` findings verified post-fix, **`0` Critical / `0` High remaining**) and **Google Gemini Security Auditor**, alongside **10,000-run Foundry invariant fuzzing (`11 / 11` passing)**:

- **Public 33-Page Signed Audit PDF (`0` CAPTCHA):** https://chronoraid.com/security-audit.pdf ([docs/ChronoRaid-Arena-Dual-AI-Security-Audit.pdf](./docs/ChronoRaid-Arena-Dual-AI-Security-Audit.pdf))
- **Interactive Audit & Solvency Report:** https://chronoraid.com/audit
- **Key Player Safety Guarantees:**
  - **Zero ERC-20 Approvals to Claim:** `ChronoShard.claimGenesisDrop(...)` and our `0-Connect` `2,500 $CHRONO` Gasless Push require **zero** `approve()`, `permit()`, or `setApprovalForAll()` permissions.
  - **Zero External NPM Dependencies in Game Engine:** `services/engine/` runs 100% on Node.js 22 standard library (`0` supply-chain dependency attack surface), protected by per-request 128-bit Nonce Level-3 CSP, HSTS, `0` `innerHTML` sinks, and `0` inline `onclick` handlers.
  - **Pull-Over-Push Vault Solvency Invariant:** `ArenaVault.sol` maintains `activePrizePool + totalClaimable == totalEscrowedLiabilities` across `81%` Raider Prize Pool / `15%` Same-Block Referrer / `4%` Protocol Treasury splits.

---

## Repository Structure & Local Verification

```text
chronoraid-arena/
├── contracts/
│   ├── src/
│   │   ├── ArenaVault.sol           # 81/15/4 bounty escrow, EIP-712 RewardClaim, Sonic 90% FeeM (#282)
│   │   ├── RelicItems.sol           # Elemental Relic crafting (+8% Raid DMG / Lv)
│   │   ├── ChronoShard.sol          # 100M fixed-cap $CHRONO ERC-20, 40% Genesis escrow & Overdrive burn
│   │   └── ChronoBatchDisperser.sol # Pull-from-funder clean ERC-20 batch disperser (0 token retention)
│   └── test/                        # 10,000-run Foundry invariant & adversarial fuzz suites
├── apps/web-miniapp/                # Invisible Kaia/Sonic locale & Mini-App chain router
├── services/engine/                 # Zero-dependency Node.js 22 Boss Raid engine, anti-cheat & SSR UI
├── brand-kit/                       # Official logos & ecosystem portal assets
└── SECURITY.md                      # Dual-AI audit attestations, trust boundaries & disclosure policy
```

### Run All Tests Locally

```bash
# 1. Run 10,000-run Foundry Solidity invariant & fuzz suite
cd contracts && forge test --fuzz-runs 10000 -vv

# 2. Run Node.js 22 game engine, CSP, anti-cheat & EIP-712 unit tests (0 npm install required)
cd .. && node --test apps/web-miniapp/src/chainRouter.test.mjs services/engine/src/server.test.mjs
```

---

## Official Links

- **Play Live (Web):** https://chronoraid.com/
- **Open-Source GitHub:** https://github.com/chronoslabdev/chronoraidarena
- **Engineering Changelog:** [docs/CHANGELOG.md](./docs/CHANGELOG.md)
- **Dual-AI Audit Summary:** [docs/DUAL_AI_SECURITY_AUDIT.md](./docs/DUAL_AI_SECURITY_AUDIT.md)
- **Telegram Mini App:** https://t.me/ChronoRaidArenaBot
- **Telegram Announcements:** https://t.me/ChronoRaidArena
- **X (Twitter):** https://x.com/chronoraidarena
- **Security & Operations Contact:** `chronoslabs.ops@proton.me`
