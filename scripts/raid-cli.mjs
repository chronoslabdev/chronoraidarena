#!/usr/bin/env node
/**
 * ChronoRaid Arena — Zero-Dependency Playable Terminal Boss Raid CLI (`npm run raid`)
 *
 * Lets developers & security auditors who `git clone` https://github.com/chronoslabdev/chronoraidarena
 * play a live physics-verified 90-second Boss Raid against https://chronoraid.com directly from their
 * terminal (Node.js >= 20, zero npm install required), inspect live open Kaia/Sonic Top-3 Mainnet
 * Bounty slots (2.025 KAIA + 2.025 S daily), and check 0x wallet eligibility for 12,500 $CHRONO!
 */

const BASE_URL = (process.env.CHRONORAID_URL || 'https://chronoraid.com').replace(/\/$/, '');

function parseArgs(argv) {
  const out = { handle: '', wallet: '', chain: '' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if ((a === '--handle' || a === '-h') && argv[i + 1]) out.handle = String(argv[++i]).trim();
    else if ((a === '--wallet' || a === '-w') && argv[i + 1]) out.wallet = String(argv[++i]).trim();
    else if ((a === '--chain' || a === '-c') && argv[i + 1]) out.chain = String(argv[++i]).trim().toLowerCase();
    else if (/^0x[0-9a-fA-F]{40}$/.test(a)) out.wallet = a;
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function reqJson(path, { method = 'GET', token = '', body = null } = {}) {
  const headers = { 'User-Agent': 'ChronoRaid-CLI-Raider/0.56' };
  if (token) headers['X-Session-Token'] = token;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch (_) {}
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${path}: ${json.error || text.slice(0, 120)}`);
  }
  return json;
}

async function main() {
  const args = parseArgs(process.argv);
  const handle = args.handle || `CliRaider-${Math.floor(1000 + Math.random() * 8999)}`;
  const forceChain = args.chain === 'kaia' || args.chain === 'sonic' ? args.chain : '';

  console.log('\n⚔️  CHRONORAID ARENA — LIVE MAINNET TERMINAL RAID (Sonic 146 × Kaia 8217)');
  console.log('   Live on DefiLlama (#9798): https://defillama.com/protocol/chronoraid-arena\n');

  const [boss, session] = await Promise.all([
    reqJson('/api/v1/boss/today'),
    reqJson('/api/v1/session/onboard', {
      method: 'POST',
      body: { handle, locale: 'en-US', forceChain, surface: 'web' },
    }),
  ]);

  const bossName = (boss.names && boss.names.en) || 'Temporal Warden';
  console.log(`👹 Day ${boss.day_index} Warden : ${bossName} (${Number(boss.current_hp).toLocaleString()} / ${Number(boss.max_hp).toLocaleString()} HP • Weak: ${boss.elemental_weakness})`);
  console.log(`🛡️  Raider Session: ${session.handle} (${session.accountId.slice(0, 10)}… on ${String(session.transparentChain).toUpperCase()})`);

  const ticketRes = await reqJson('/api/v1/raid/start', {
    method: 'POST',
    token: session.sessionToken,
    body: { accountId: session.accountId, chain: session.transparentChain },
  });

  console.log('\n⚡ Executing 3-Strike Elemental Combo (human-cadence anti-cheat verified)...');
  const t0 = Date.now();
  const combatLog = [];
  const strikes = [
    { delay: 0, skill: 'lightning', label: '⚡ Void Bolt (2.0x Crit)' },
    { delay: 230, skill: 'blade', label: '🗡️  Chrono Slash (+0.3x Combo)' },
    { delay: 260, skill: 'nova', label: '💥 Nova Burst (Heavy AoE Finisher)' },
  ];
  for (const st of strikes) {
    if (st.delay > 0) await sleep(st.delay);
    const tMs = Date.now() - t0;
    combatLog.push({ tMs, skill: st.skill });
    console.log(`   [${String(tMs).padStart(3, ' ')}ms] ${st.label}`);
  }

  const raidRes = await reqJson('/api/v1/raid/submit', {
    method: 'POST',
    token: session.sessionToken,
    body: {
      accountId: session.accountId,
      handle: session.handle,
      chain: session.transparentChain,
      damage: 3400,
      payoutWallet: /^0x[0-9a-fA-F]{40}$/.test(args.wallet) ? args.wallet : '',
      raidTicket: ticketRes.raidTicket,
      combatLog,
    },
  });

  console.log(`\n🏆 RAID VERIFIED! Dealt +${Number(raidRes.damageDealt).toLocaleString()} DMG • Global Rank #${raidRes.playerRank || '?'} • Boss HP: ${Number(raidRes.bossRemainingHp).toLocaleString()}`);

  const lb = await reqJson('/api/v1/leaderboard');
  const p = lb.bounty_podium || {};
  console.log(`💰 Tonight's 00:00 UTC Mainnet Podium: ${p.open_slots_kaia ?? 3}/3 Kaia Slots Open (2.025 KAIA) • ${p.open_slots_sonic ?? 2}/3 Sonic Slots Open (2.025 S)`);

  if (/^0x[0-9a-fA-F]{40}$/.test(args.wallet)) {
    const elig = await reqJson(`/api/v1/airdrop/check?wallet=${encodeURIComponent(args.wallet)}`);
    const s = elig.chains.sonic;
    const k = elig.chains.kaia;
    console.log(`🪂 0x Airdrop Check (${args.wallet.slice(0, 8)}…):`);
    console.log(`   • Sonic (146): ${s.walletLivenessOk ? `ELIGIBLE for ${s.totalAllocationChrono.toLocaleString()} CHRONO` : s.livenessReason} (${s.foundingSpotsRemaining}/100 5x spots left)`);
    console.log(`   • Kaia (8217): ${k.walletLivenessOk ? `ELIGIBLE for ${k.totalAllocationChrono.toLocaleString()} CHRONO` : k.livenessReason} (${k.foundingSpotsRemaining}/100 5x spots left)`);
  } else {
    console.log('💡 Tip: Re-run with `npm run raid -- --wallet 0xYourSonicOrKaiaAddress` to check 12,500 $CHRONO Founding 100 eligibility!');
  }

  console.log(`\n👉 Lock Bounty & Claim 12,500 $CHRONO (0 Approvals): ${BASE_URL}/airdrop\n`);
}

main().catch((err) => {
  console.error('❌ Raid CLI Error:', err.message || err);
  process.exit(1);
});
