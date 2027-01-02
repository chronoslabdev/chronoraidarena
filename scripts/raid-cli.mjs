#!/usr/bin/env node
/**
 * ChronoRaid Arena — Zero-Dependency Playable Terminal Boss Raid & Airdrop Preview CLI (`npm run raid`)
 *
 * Lets developers & security auditors who `git clone` https://github.com/chronoslabdev/chronoraidarena
 * test a live physics-attested 90-second Boss Raid in CLI preview mode (`surface: 'cli'`, ineligible for
 * Mainnet bounty settlement per Q4M-V58-14 so automated scripts cannot farm daily Top-3 or First-Blood pools),
 * inspect live open Kaia/Sonic Top-3 Mainnet Bounty slots, and check 0x wallet eligibility for 12,500 $CHRONO
 * (pass wallet securely via `CHRONORAID_WALLET=0x... npm run raid` or piped stdin to avoid shell-history exposure).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';

const RAW_BASE_URL = (process.env.CHRONORAID_URL || 'https://chronoraid.com').trim().replace(/\/$/, '');

function validateBaseUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('INVALID_CHRONORAID_URL');
  }
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const allowLocal = process.env.CHRONORAID_ALLOW_LOCAL === '1';
  const isPinnedLocal =
    allowLocal &&
    (host === '127.0.0.1' || host === 'localhost') &&
    (port === '8080' || port === '8090') &&
    (parsed.protocol === 'http:' || parsed.protocol === 'https:');
  const isProd = (host === 'chronoraid.com' || host === 'www.chronoraid.com') && parsed.protocol === 'https:' && port === '443';
  if (!isPinnedLocal && !isProd) {
    throw new Error(
      `UNTRUSTED_CHRONORAID_URL_HOST: ${host}:${port} (allowed: https://chronoraid.com or CHRONORAID_ALLOW_LOCAL=1 localhost:8080/8090)`
    );
  }
  return parsed.origin;
}

const BASE_URL = validateBaseUrl(RAW_BASE_URL);

function readStdinWalletIfPiped() {
  try {
    if (!process.stdin.isTTY) {
      const buf = fs.readFileSync(0, 'utf8').trim();
      if (/^0x[0-9a-fA-F]{40}$/.test(buf)) return buf;
    }
  } catch (_) {}
  return '';
}

function parseArgs(argv) {
  const out = {
    handle: '',
    wallet: String(process.env.CHRONORAID_WALLET || '').trim() || readStdinWalletIfPiped(),
    chain: '',
  };
  for (let i = 2; i < argv.length; i++) {
    const a = String(argv[i] || '');
    if ((a === '--handle' || a === '-h') && argv[i + 1]) out.handle = String(argv[++i]).trim();
    else if (a.startsWith('--handle=')) out.handle = a.slice('--handle='.length).trim();
    else if ((a === '--wallet' || a === '-w') && argv[i + 1]) out.wallet = String(argv[++i]).trim();
    else if (a.startsWith('--wallet=')) out.wallet = a.slice('--wallet='.length).trim();
    else if ((a === '--chain' || a === '-c') && argv[i + 1]) out.chain = String(argv[++i]).trim().toLowerCase();
    else if (a.startsWith('--chain=')) out.chain = a.slice('--chain='.length).trim().toLowerCase();
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Q4M-V58-30 Fix: Strip ALL ASCII/C1 control codes AND Unicode format/bidi/isolate characters (U+202A..202E, U+2066..2069, Cf, Cc)
function stripTerminalControlChars(val) {
  return String(val ?? '').replace(/[\p{Cf}\p{Cc}\u200B-\u200F\u2028-\u202F\u2066-\u2069\uFEFF]/gu, '');
}

function formatSafeAddressPrefix(addr) {
  const s = String(addr || '').trim();
  return /^0x[0-9a-fA-F]{40}$/.test(s) ? `"${s.slice(0, 10)}…${s.slice(-4)}"` : '"<invalid-addr>"';
}

async function reqJson(path, { method = 'GET', token = '', body = null } = {}) {
  const headers = { 'User-Agent': 'ChronoRaid-CLI-Raider/0.58' };
  if (token) headers['X-Session-Token'] = token;
  if (body) headers['Content-Type'] = 'application/json';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text); } catch (_) {}
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} on ${path}: ${stripTerminalControlChars(json.error || text.slice(0, 120))}`);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const rawHandle = args.handle.replace(/[^A-Za-z0-9 _#.-]/g, '').trim().slice(0, 22);
  const handle = rawHandle || `CliPreview-${crypto.randomInt(1000, 9999)}`;
  const validWallet = /^0x[0-9a-fA-F]{40}$/.test(args.wallet) ? args.wallet : '';
  const forceChain = args.chain === 'kaia' || args.chain === 'sonic' ? args.chain : '';

  console.log('\n⚔️  CHRONORAID ARENA — DEVELOPER TERMINAL RAID PREVIEW (Sonic 146 × Kaia 8217)');
  console.log('   Live on DefiLlama (#9798): https://defillama.com/protocol/chronoraid-arena\n');

  const [boss, session] = await Promise.all([
    reqJson('/api/v1/boss/today'),
    reqJson('/api/v1/session/onboard', {
      method: 'POST',
      body: { handle, locale: 'en-US', forceChain, surface: 'cli' },
    }),
  ]);

  const bossName = stripTerminalControlChars((boss.names && boss.names.en) || 'Temporal Warden');
  const weakness = stripTerminalControlChars(boss.elemental_weakness || 'void-lightning');
  const sessHandle = stripTerminalControlChars(session.handle);
  const sessChain = session.transparentChain === 'kaia' ? 'kaia' : 'sonic';
  const safeAcctDisplay = formatSafeAddressPrefix(session.accountId);

  console.log(`👹 Day ${Number(boss.day_index || 1)} Warden : "${bossName}" (${Number(boss.current_hp || 0).toLocaleString()} / ${Number(boss.max_hp || 0).toLocaleString()} HP • Weak: "${weakness}")`);
  console.log(`🛡️  CLI Sandbox   : "${sessHandle}" (${safeAcctDisplay} on ${sessChain.toUpperCase()} • surface=cli preview)`);

  const ticketRes = await reqJson('/api/v1/raid/start', {
    method: 'POST',
    token: session.sessionToken,
    body: { accountId: session.accountId, chain: sessChain },
  });

  console.log('\n⚡ Simulating 3-Strike Elemental Combo (jittered CLI preview)...');
  const t0 = Date.now();
  const combatLog = [];
  const strikes = [
    { delay: 90 + crypto.randomInt(20, 75), skill: 'lightning', label: '⚡ Void Bolt (2.0x Crit)' },
    { delay: 220 + crypto.randomInt(25, 95), skill: 'blade', label: '🗡️  Chrono Slash (+0.3x Combo)' },
    { delay: 250 + crypto.randomInt(30, 110), skill: 'nova', label: '💥 Nova Burst (Heavy AoE Finisher)' },
  ];
  for (const st of strikes) {
    await sleep(st.delay);
    const tMs = Date.now() - t0;
    combatLog.push({ tMs, skill: st.skill });
    console.log(`   [${String(tMs).padStart(3, ' ')}ms] ${st.label}`);
  }

  const raidRes = await reqJson('/api/v1/raid/submit', {
    method: 'POST',
    token: session.sessionToken,
    body: {
      accountId: session.accountId,
      handle: sessHandle,
      chain: sessChain,
      damage: 3200,
      raidTicket: ticketRes.raidTicket,
      combatLog,
    },
  });

  console.log(`\n🏆 CLI SANDBOX RAID SETTLED! Dealt +${Number(raidRes.damageDealt || 0).toLocaleString()} DMG • Boss HP: ${Number(raidRes.bossRemainingHp || 0).toLocaleString()}`);

  const lb = await reqJson('/api/v1/leaderboard');
  const p = lb.bounty_podium || {};
  const openK = Number.isFinite(Number(p.open_slots_kaia)) ? Number(p.open_slots_kaia) : 3;
  const openS = Number.isFinite(Number(p.open_slots_sonic)) ? Number(p.open_slots_sonic) : 2;
  const unlockCd = stripTerminalControlChars(lb.unlock_countdown_human || '00:00 UTC');
  console.log(`💰 Live 00:00 UTC Top-3 Podium (${unlockCd} left): ${openK}/3 Kaia Slots Open (2.025 KAIA) • ${openS}/3 Sonic Slots Open (2.025 S)`);
  console.log('⚒️  On-Chain Armory: RelicItems.forgeRelic (0.001 S / 0.001 KAIA fee) unlocks +5 Overdrive Raids & +8% DMG.');

  if (validWallet) {
    const [elig, arm] = await Promise.all([
      reqJson(`/api/v1/airdrop/check?wallet=${encodeURIComponent(validWallet)}`),
      reqJson(`/api/v1/armory/status?wallet=${encodeURIComponent(validWallet)}&chain=${sessChain}`),
    ]);
    const s = elig.chains.sonic;
    const k = elig.chains.kaia;
    const beaconNote = arm.armory && arm.armory.beaconHolderActive ? ' • 🟢 +10% 500-CHRONO Beacon Overdrive ACTIVE!' : '';
    console.log(`🪂 Read-Only 0x Airdrop & Armory Check (${formatSafeAddressPrefix(validWallet)})${beaconNote}:`);
    console.log(`   • Sonic (146): ${s.walletLivenessOk ? `ELIGIBLE for ${Number(s.totalAllocationChrono || 0).toLocaleString()} CHRONO` : `"${stripTerminalControlChars(s.livenessReason)}"`} (${Number(s.foundingSpotsRemaining || 0)}/100 5x spots left)`);
    console.log(`   • Kaia (8217): ${k.walletLivenessOk ? `ELIGIBLE for ${Number(k.totalAllocationChrono || 0).toLocaleString()} CHRONO` : `"${stripTerminalControlChars(k.livenessReason)}"`} (${Number(k.foundingSpotsRemaining || 0)}/100 5x spots left)`);
  } else {
    console.log('💡 Privacy-Safe 0x Eligibility Check (avoids shell history):');
    console.log('   CHRONORAID_WALLET=0xYourSonicOrKaiaAddress npm run raid');
  }

  console.log(`\n👉 Play Ranked Bounty Raid & Claim 12,500 $CHRONO in Browser/Telegram: ${BASE_URL}/airdrop`);
  console.log('⭐ Enjoying ChronoRaid\'s zero-dep Node 22 + Foundry stack? Star us: https://github.com/chronoslabdev/chronoraidarena\n');
}

main().catch((err) => {
  console.error('❌ Raid CLI Error:', stripTerminalControlChars(err.message || err));
  process.exit(1);
});
