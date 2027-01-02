# ChronoRaid Arena — Public Engineering Changelog (`v0.27` → `v0.57`)

All production smart contracts, game engine releases, security audit remediations, and dual-chain Mainnet operations by **ChronosLabs** (`chronoslabs.ops@proton.me`).

---

## `v0.57.0` — `0.001` Elemental Relic `+5` Instant Raid Refill on `HTTP 402`, Secret-Free Telegram Mini App `initData` HMAC Relay & Sonic `$CHRONO` Beacon Wave 2 (`3,000+` Holders) (2027-01-02)
- **`0.001` Elemental Relic `+5` Instant Overdrive Raid Refill (`contracts.mjs`, `server.mjs`, `index.html`):** Forging an on-chain Elemental Relic (`RelicItems.forgeRelic`, `0.001 S / 0.001 KAIA` = `<$0.0005`, `0` approvals) now unlocks **`+5` instant bonus Boss Raid sorties per Relic level** (up to `+25` raids across 5 levels) in addition to `+8%` permanent Raid DMG and `12,500 $CHRONO` airdrop liveness qualification. Upgraded the `HTTP 402` (`FREE_GAS_CAP_REACHED`) Out-of-Moves modal to preserve the player's buffered combo and auto-settle immediately upon Relic confirmation.
- **Secret-Free Telegram Mini App `initData` HMAC Relay (`server.mjs`, `telegram_webhook_server.py`):** Added `/internal/tg/verify-initdata` protected by `X-Internal-Relay-Sig` HMAC-SHA256 authentication so `chronoraid-engine` verifies cryptographic `Telegram.WebApp.initData` signatures without holding `TELEGRAM_BOT_TOKEN` in the public web container.
- **Sonic Mainnet `$CHRONO` Vanguard Beacon Wave 2 (`chrono_beacon_disperser.py`):** Expanded Sonic Mainnet (`146`, Sonic 90% FeeM `#282`) clean `500 $CHRONO` Vanguard Beacon dispersal from `1,000` → **`2,000` verified active Sonic EOAs** (`3,000+` total dual-chain verified `$CHRONO` holders), prioritizing verified organic Sonic player wallets.
- **Autonomous Worker Resilience (`orchestrator.py`, `daily_scorecard.json`):** Added empty-response model fallback guarding on `ceo-cto` and live Firestore/vault scorecard telemetry overlay on `economy-sentinel`.

## `v0.56.0` — Auto-Start Opening Boss Encounter, Gas-Free `0.01` First-Blood Push, Playable `npm run raid` CLI & `+EV` Bounty Alerts (2027-01-01)
- **Auto-Start Opening Boss Encounter & 1-Tap Telegram Header CTA (`index.html`):** Added an automatic 2-strike opening Boss skirmish at `t = 260ms` for cold visitors (`⚡ Vanguard Bolt -920!` → `🗡️ Core Exposed -1,140!` → 1-tap arena finisher), a live SonicScan/KaiaScan verified proof strip, and a top-header **`✈️ TG +3`** Telegram Mini App quick-launch pill.
- **Instant Gas-Free `0.01 S / 0.01 KAIA` First-Blood Welcome Push & Pentest-Proof Podium Filter (`bounty_settler.py`, `server.mjs`):** Added multi-RPC EOA-verified gas-free `0.01` native welcome drop alongside EIP-712 `0.05` First-Blood vouchers (strictly 1 lifetime push per wallet & account, `5/day/chain` cap, `25` native treasury circuit breaker), and filtered automated security-probe handles/empty sybil wallets out of `summarizeBountyPodium` so real open Top-3 payout slots display accurately.
- **Playable Zero-Dep Terminal Raid CLI (`scripts/raid-cli.mjs` / `npm run raid`):** Added an interactive terminal Boss Raid & `0x` Airdrop Checker CLI for open-source developers cloning the repository (`282+` clones across `101+` unique cloners).
- **`+EV` Open Podium X Alerts (`social_publisher.py`, `x_ecosystem_engager.py`):** Upgraded X broadcasts to surface live unclaimed daily `2.025 KAIA + 2.025 S` payout slots and replaced `HTTP 403` Free-Tier timeline reads with a compliant 12-hour `+EV` On-Chain Telemetry Builder Note.

## `v0.55.0` — Live DefiLlama Protocol Dashboard (`#9798`), 1-Tap Post-Raid `0.001` Relic Micro-Forge & RFC 9116 `security.txt` (2026-12-30)
- **Live on DefiLlama (`https://defillama.com/protocol/chronoraid-arena`):** Official DefiLlama Protocol Dashboard `#9798` published live across Sonic (`146`) and Kaia (`8217`); updated DefiLlama proof badges across https://chronoraid.com/, `/airdrop`, `/token`, `/audit`, `/contracts`, `/chrono.tokenlist.json`, and `/api/v1/bounty/ev-radar`.
- **1-Tap Post-Raid & Airdrop `0.001` Elemental Relic Micro-Forge (`index.html`):** Added in-modal **`#btnVictoryForgeRelic`** (`0.001 S / 0.001 KAIA` = `<$0.0005` for `+8%` Raid DMG Overclock + instant `12,500 $CHRONO` airdrop wallet liveness qualification), **`#btnVictoryClaimBounty`** (direct in-modal EIP-712 Mainnet Bounty Voucher claim & withdraw), and **`#btnAirdropForgeRelic`** with automatic Sonic/Kaia network switching and post-tx cache-bypassing eligibility refresh.
- **RFC 9116 Security Researcher Discovery (`/.well-known/security.txt`):** Published standard `/.well-known/security.txt` and `/security` → `/audit` redirects pointing researchers directly to the 26-page Dual-AI Security Audit PDF and `chronoslabs.ops@proton.me`.

## `v0.54.0` — 1-Tap Play-First Instant Raid Conversion Overhaul & Official DefiLlama Protocol Merge (2026-12-28)
- **Official DefiLlama & Ecosystem Directory Merges:** `DefiLlama/DefiLlama-Adapters#22983` (tracking dual-chain `ArenaVault.sol` reserves on Sonic `146` and Kaia `8217`) and `kalanakt/awesome-telegram#303` merged upstream; surfaced verifiable DefiLlama proof badges across https://chronoraid.com/, `/airdrop`, `/token`, `/audit`, `/contracts`, `/chrono.tokenlist.json`, and `/api/v1/bounty/ev-radar`.
- **Sub-Second 1-Tap Play-First Conversion Overhaul (`index.html`):** Eliminated the secondary-RPC startup block in `initSession()` by pre-warming `fetchRaidTicket()` immediately upon `/api/v1/session/onboard` completion while hydrating secondary metrics asynchronously, queued early pre-session taps onto `sessionReadyPromise` (`0` dropped clicks), rendered `#introStrikePrompt` open at `t = 0ms`, and upgraded new-visitor first taps + a new above-the-fold **`#airdropPlayFirstBox` Play-First Boss Strike CTA** on `/airdrop` to fire and settle a complete 3-hit physics combo (`lightning` → `blade` → `nova`) in `<0.7s` before asking for a `0x` wallet address.

## `v0.53.0` — CORS Vector/PNG `$CHRONO` Token Assets, DefiLlama TVL Registry & 6h DEX Pulse (2026-12-28)
- Published standardized pure-vector and raster token assets (`logo.svg`, `logo-128.png`, `logo-32.png`) with wildcard CORS (`Access-Control-Allow-Origin: *`) on https://chronoraid.com/ and under `brand-kit/` for wallet, explorer, and token-list CDNs.
- Added **DefiLlama `ArenaVault.sol` TVL Registry Entry** (`integrations/defillama/chronoraid-arena/index.js`) tracking on-chain native `S` / `KAIA` and whitelisted `USDC.e` / `USDT` bounty reserves across Sonic (`146`) and Kaia (`8217`).
- Upgraded autonomous 6-hourly growth cycles to pulse both **SpookySwap V2 (Sonic)** (`0x1ed68ad51f0dffb3c2d31bace093fc025f9bcd65`) and **DragonSwap V2 (Kaia)** (`0xb6411f6082c26893c4f48ab18e355d010ea4f6dd`) 24h charts on DexScreener & GeckoTerminal.

## `v0.52.0` — `Qwen 4Max` Delta Security Audit (`107 / 107` Verified), WebAudio Synth SFX & Mobile Haptics (2026-12-27)
- Completed full-stack **Alibaba `qwen4-max` Delta Security Audit & Post-Fix Re-Verification** (`chatcmpl-b544dec2-6b95-9288-b26a-9241adcbded4` -> `chatcmpl-347469e6-a4f3-96dc-8351-76e386cb6214`, `115,543` delta reasoning chars; **`345,107` total `qwen4-max` reasoning chars across `6` passes, `107 / 107` findings verified, `0` Critical / `0` High remaining**) covering `ChronoBatchDisperser.sol` (`v2`), `0-Connect` Gasless Push Relay, Top-3 Settler existence idempotency, Armory/Streak/Token/TokenList hardening, and allowlist-based Zero-PII public GitHub export.
- Added **Zero-Asset WebAudio Synth Combat SFX & Telegram Mobile Haptics** (`HapticFeedback.impactOccurred` / `notificationOccurred` + persistent `🔊 SFX` toggle) with `55ms` trigger throttling, `6`-voice polyphony cap, and `visibilitychange` / `pagehide` lifecycle cleanup (`0` extra network bytes).
- Published updated **26-Page Formal Dual-AI Security Audit PDF** (`SHA-256: 1629325491cc2d2d74673f7c3a73b319804886b8157536412bb33bbd19509710`) across https://chronoraid.com/security-audit.pdf, https://chronoraid.com/audit, and `docs/ChronoRaid-Arena-Dual-AI-Security-Audit.pdf`.

## `v0.50.0` — Public Open-Source GitHub Launch & Continuous 10k Fuzz CI (2026-12-27)
- Open-sourced the complete **ChronoRaid Arena** smart contract suite (`ArenaVault.sol`, `RelicItems.sol`, `ChronoShard.sol`, `ChronoBatchDisperser.sol`), 10,000-run Foundry fuzz tests, zero-dependency Node.js 22 combat/anti-cheat engine, Web/Telegram Mini-App frontend, and formal 16-page Dual-AI Security Audit at https://github.com/chronoslabdev/chronoraidarena.
- Enabled automated GitHub Actions CI (`.github/workflows/ci.yml`) running Node 22 security unit tests and 10,000-run Foundry invariant fuzzing on every commit.
- Cross-linked the public GitHub repository across https://chronoraid.com/, `/airdrop`, `/audit`, `/token`, `/contracts`, `chrono.tokenlist.json`, `feem-metadata.json` (Sonic FeeM `#282`), `llms.txt`, and `@ChronoRaidArenaBot`.

## `v0.48.0` – `v0.49.0` — `/token` Hub, Uniswap TokenList, In-Game Armory & 7-Day Daily Raid Streak (2026-12-27)
- Shipped https://chronoraid.com/token and Uniswap-standard https://chronoraid.com/chrono.tokenlist.json covering Sonic Mainnet (`146`) and Kaia Mainnet (`8217`) `$CHRONO` deployments, live SpookySwap V2 & DragonSwap V2 pools, and `2,000+` verified Mainnet holders.
- Added live in-game **Armory & Streak Strip** (`#armoryStreakBox`): automatic server-verified **`+10%` Vanguard Beacon Overdrive** for wallets holding `>=500 $CHRONO`, 1-tap `burnForOverdrive` (`500 $CHRONO` burn -> `+5%` permanent DMG up to `+25%`), 1-tap `forgeRelic` (`+8%` elemental DMG per level), and a **7-Day Daily Raid Streak (`1.0x` → `2.0x` DMG multiplier)**.
- Upgraded `@ChronoRaidArenaBot` to 4 viral Telegram `inline_query` group cards plus `/token` and `/dex` commands.

## `v0.45.0` – `v0.47.0` — `2,000`-Wallet Mainnet `$CHRONO` Beacon Dispersal & `0-Connect` Gasless Push Claim (2026-12-27)
- Deployed & Sourcify-verified `ChronoBatchDisperser.sol` (`10,000`-run Foundry-fuzzed, zero token retention, Sonic 90% FeeM `#282` registered):
  - **Sonic Mainnet (`146`):** `0x78642769ab8ad2cae177503d8c572d720516ef06` — dispersed `500 $CHRONO` each to **`1,000` active Sonic EOAs (`500,000 $CHRONO`)**.
  - **Kaia Mainnet (`8217`):** `0x20053eb9d614f758ca27202c7879838fa5b8d5a0` — dispersed `500 $CHRONO` each to **`1,000` active Kaia EOAs (`500,000 $CHRONO`)**.
- Launched above-the-fold `/airdrop` conversion layout with in-card **1-Tap Boss Strike** and **`0-Wallet-Connect` `2,500 $CHRONO` Gasless Push Claim** (`0` wallet popup, `0` signatures, `0` approvals).

## `v0.43.0` – `v0.44.0` — Formal Dual-AI Full-Stack Security Audit (`Qwen 4Max` + `Gemini`) & 16-Page Audit PDF (2026-12-26)
- Completed independent full-stack security audit and post-fix re-verification across **Alibaba `qwen4-max`** (`229,564` deep-reasoning chars across 4 DashScope completions: `chatcmpl-e6f24ae1-bdc9-9624-9632-629b9ebb80ec`, `chatcmpl-d8afa59d-7144-9127-8433-d3a6560c410e`, `chatcmpl-3292fd10-28e9-9dd5-9f89-5fdbdc66949d`, `chatcmpl-6007eb1e-98f2-910a-bf1a-525d2435f570`) and **Google Gemini Security Auditor**: **`PASS_WITH_NOTES` (`0` Critical / `0` High remaining, `55 / 55` findings documented)**.
- Hardened frontend & engine with 256-bit `HttpOnly` + `X-Session-Token` session auth, immutable `accountId`-bound `payout_wallet` lock, `0` `innerHTML` sinks, `0` inline `onclick` attributes, per-request 128-bit Nonce CSP + HSTS, frozen `PINNED_CHAIN_CONFIG` / `PINNED_SELECTORS`, and on-chain `purchaseSeasonPass` receipt verification.
- Published 16-page formal audit report at https://chronoraid.com/security-audit.pdf and https://chronoraid.com/audit (`0` CAPTCHA).

## `v0.41.0` – `v0.42.0` — Dual-Chain `ChronoShard.sol` (`$CHRONO`) Genesis Deployment & V2 DEX Liquidity Pools (2026-12-26)
- Deployed & Sourcify-verified `ChronoShard.sol` (`100,000,000 CHRONO` immutable cap, `40%` on-chain Genesis Airdrop escrow, `0` approvals required to claim):
  - **Sonic Mainnet (`146` • FeeM `#282`):** `0xE497b03A3Bf2d8c461ceEFCe38da68d234318411`
  - **Kaia Mainnet (`8217`):** `0x36429204832417a3558711Dc6054E10C16E3167a`
- Seeded canonical V2 liquidity pools on **SpookySwap V2 (Sonic)** (`0x1ed68ad51f0dffb3c2d31bace093fc025f9bcd65`) and **DragonSwap V2 (Kaia)** (`0xb6411f6082c26893c4f48ab18e355d010ea4f6dd`).

## `v0.27.0` – `v0.39.0` — Dual-Chain Mainnet Vault Launch, Sonic 90% FeeM `#282` & Multilingual Mini-App (2026-12-22 → 2026-12-25)
- Deployed & seeded deterministic Mainnet `ArenaVault.sol` (`0xf4bff9de75feae581ff663883915ef3fcb079f5b`, `25 KAIA` + `25 S` Day-1 escrow, `81/15/4` atomic split, `0 wei` solvency delta) and `RelicItems.sol` (`0x7e4acbb3a8b3e794054357f01c7a5e516106d040`), both Sourcify `exact_match` verified.
- Registered Sonic Mainnet contracts under **Sonic 90% Fee Monetization Project `#282`**.
- Launched native **Telegram Mini App** (`@ChronoRaidArenaBot`), localized SSR routes (`EN`, `KO`, `JA`, `VI`), dynamic `1200x630` PNG scoreboard & `0x` airdrop badge cards, and automated `00:00 UTC` Top-3 + `0.05` First-Blood EIP-712 bounty settlements.
