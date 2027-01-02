import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { createGameStore } from './store.mjs';
import {
  canSponsorOnboardingGas,
  recordSponsoredMove,
  createEngineServer,
} from './server.mjs';
import { keccak256Hex } from './keccak256.mjs';
import { privateKeyToAddress, signDigestSecp256k1 } from './secp256k1Signer.mjs';
import { buildRewardClaimVoucher } from './contracts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function invokeInMemory(server, { method = 'GET', url = '/', headers = {}, body = null }) {
  return new Promise((resolve) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = Readable.from(payload ? [payload] : []);
    req.method = method;
    req.url = url;
    req.headers = headers;

    const resHeaders = {};
    let statusCode = 200;
    let out = '';

    const res = {
      headersSent: false,
      on() {},
      setHeader(k, v) {
        resHeaders[k.toLowerCase()] = v;
      },
      writeHead(code, hdrs = {}) {
        this.headersSent = true;
        statusCode = code;
        for (const [k, v] of Object.entries(hdrs)) {
          resHeaders[k.toLowerCase()] = v;
        }
      },
      end(chunk = '') {
        this.headersSent = true;
        out += chunk;
        resolve({ statusCode, headers: resHeaders, text: out });
      },
    };

    server.emit('request', req, res);
  });
}

const SAMPLE_COMBAT_LOG = [
  { tMs: 0, skill: 'blade' },
  { tMs: 220, skill: 'lightning' },
  { tMs: 490, skill: 'nova' },
];

async function issueAuthedTicket(server, session) {
  const r = await invokeInMemory(server, {
    method: 'POST',
    url: '/api/v1/raid/start',
    headers: { 'x-session-token': session.sessionToken },
    body: { accountId: session.accountId },
  });
  assert.equal(r.statusCode, 200);
  return JSON.parse(r.text).raidTicket;
}

test('enforces strict 5-move anti-sybil free gas sponsorship cap', () => {
  const player = 'line-user-test-001';
  for (let i = 1; i <= 5; i++) {
    assert.equal(canSponsorOnboardingGas(player), true);
    const res = recordSponsoredMove(player);
    assert.equal(res.sponsoredMovesUsed, i);
  }
  assert.equal(canSponsorOnboardingGas(player), false);
  assert.throws(() => recordSponsoredMove(player), /FREE_GAS_CAP_REACHED/);
});

test('serves Mini-App UI, authenticated Kaia/Sonic session onboarding, hardened raid settlement, and Dual-AI security audit endpoints', async () => {
  const server = createEngineServer();

  // 1. UI HTML, Level-3 Nonce CSP, HSTS & Telegram Mini App frame-ancestors security policy
  const uiRes = await invokeInMemory(server, { method: 'GET', url: '/' });
  assert.equal(uiRes.statusCode, 200);
  assert.match(uiRes.text, /CHRONORAID ARENA/);
  assert.match(uiRes.headers['content-security-policy'], /web\.telegram\.org/);
  assert.match(uiRes.headers['content-security-policy'], /script-src 'self' 'nonce-[A-Za-z0-9+/=]+'/);
  assert.match(uiRes.headers['strict-transport-security'], /max-age=63072000/);
  assert.equal(uiRes.headers['x-content-type-options'], 'nosniff');
  assert.equal(uiRes.headers['x-frame-options'], undefined);

  // Verify zero innerHTML sinks & zero inline onclick handlers in index.html (Q4M-FE-02, 06, 07, 11)
  const rawHtmlFile = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.equal(/\.innerHTML\b/.test(rawHtmlFile), false, 'index.html must contain zero innerHTML sinks');
  assert.equal(/\bonclick\s*=/.test(rawHtmlFile), false, 'index.html must contain zero inline onclick attributes');
  assert.equal(/deployVaultFromBrowser/.test(rawHtmlFile), false, 'unused deployVaultFromBrowser must be removed');

  // 2. Transparent Kaia routing + cryptographic 256-bit sessionToken for Korean LINE user
  const onboardRes = await invokeInMemory(server, {
    method: 'POST',
    url: '/api/v1/session/onboard',
    headers: { 'user-agent': 'Mozilla/5.0 Mobile LINE/14.5.0' },
    body: { handle: 'SeoulTester', locale: 'ko-KR' },
  });
  assert.equal(onboardRes.statusCode, 200);
  assert.match(onboardRes.headers['set-cookie'], /chronoraid_st=[0-9a-f]{64};.*HttpOnly; Secure; SameSite=Strict/);
  const session = JSON.parse(onboardRes.text);
  assert.equal(session.transparentChain, 'kaia');
  assert.equal(session.remainingFreeMoves, 5);
  assert.match(session.sessionToken, /^[0-9a-f]{64}$/);

  // 3. Fail-closed Raid damage settlement (requires X-Session-Token + HMAC raidTicket + physics combatLog)
  const firstTicket = await issueAuthedTicket(server, session);
  const raidRes = await invokeInMemory(server, {
    method: 'POST',
    url: '/api/v1/raid/submit',
    headers: { 'x-session-token': session.sessionToken },
    body: {
      accountId: session.accountId,
      handle: session.handle,
      chain: session.transparentChain,
      damage: 2400,
      raidTicket: firstTicket,
      combatLog: SAMPLE_COMBAT_LOG,
    },
  });
  assert.equal(raidRes.statusCode, 200);
  const raid = JSON.parse(raidRes.text);
  assert.equal(raid.damageDealt, 2400);
  assert.equal(raid.quota.remainingFreeMoves, 4);
  assert.equal(raid.rewardVoucher.standard, 'EIP-712');
  assert.equal(raid.rewardVoucher.chainId, 1001);
  assert.equal(raid.rewardVoucher.message.player, session.accountId);

  // 4. 15% Referral Waitlist registration
  const wlRes = await invokeInMemory(server, {
    method: 'POST',
    url: '/api/v1/waitlist/register',
    body: { handle: 'SeoulTester', contact: '@seoul', chain: 'kaia' },
  });
  assert.equal(wlRes.statusCode, 200);
  const wl = JSON.parse(wlRes.text);
  assert.equal(wl.referralShareBps, 1500);
  assert.ok(wl.founderWallet.startsWith('0x'));

  // 5. Dual-chain contracts metadata
  const metaRes = await invokeInMemory(server, { method: 'GET', url: '/api/v1/contracts/meta' });
  assert.equal(metaRes.statusCode, 200);
  const meta = JSON.parse(metaRes.text);
  assert.equal(meta.splitBps.prizePool, 8100);
  assert.equal(meta.splitBps.referrer, 1500);
  assert.equal(meta.splitBps.treasury, 400);
  assert.equal(meta.networks.kaia_testnet.chainId, 1001);
  assert.equal(meta.networks.sonic_testnet.chainId, 14601);
  assert.equal(meta.networks.kaia_mainnet.chainId, 8217);
  assert.equal(meta.networks.sonic_mainnet.chainId, 146);
  assert.equal(meta.selectors.claimRaidReward, '0x72bfa770');
  assert.equal(meta.selectors.registerMe, '0x55af8535');

  const testPk = '0x' + '0'.repeat(63) + '1';
  assert.equal(privateKeyToAddress(testPk), '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf');
  const mainnetVoucher = buildRewardClaimVoucher({
    chainKey: 'sonic',
    raidDay: 2,
    player: session.accountId,
    amountWei: 50000000000000000n,
    nonce: 0,
    liveContracts: {
      network_mode: 'mainnet',
      sonic_mainnet_vault_address: '0xf3dfe114b44ee84fff6b1ff4c44c404adc8f9447',
    },
    signerPrivateKey: testPk,
  });
  assert.equal(mainnetVoucher.chainId, 146);
  assert.equal(mainnetVoucher.networkMode, 'mainnet');
  assert.ok(mainnetVoucher.signature.v === 27 || mainnetVoucher.signature.v === 28);
  assert.equal(mainnetVoucher.signature.signer, '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf');
  const directSig = signDigestSecp256k1(mainnetVoucher.eip712Digest, testPk);
  assert.equal(directSig.r, mainnetVoucher.signature.r);

  // 6. Localized AI Growth Bulletin endpoint (EN / KO / JA / VI)
  const growthRes = await invokeInMemory(server, { method: 'GET', url: '/api/v1/growth/latest' });
  assert.equal(growthRes.statusCode, 200);
  const growth = JSON.parse(growthRes.text);
  assert.ok(growth.posts.en && growth.posts.ko && growth.posts.ja && growth.posts.vi);
  assert.equal(meta.selectors.purchaseSeasonPass, '0x631da18a');
  assert.equal(meta.selectors.enterBossRaid, '0xb7fbbb96');
  assert.equal(keccak256Hex('transfer(address,uint256)').slice(0, 10), '0xa9059cbb');
  assert.equal(raid.rewardVoucher.eip712Digest.length, 66);

  // 7. Phase C + Qwen 4Max Combat Anti-Cheat: mandatory ticket + replay & speedhack rejection
  const raidTicket = await issueAuthedTicket(server, session);
  const validLog = [
    { tMs: 0, skill: 'blade' },
    { tMs: 220, skill: 'lightning' },
    { tMs: 490, skill: 'nova' },
    { tMs: 810, skill: 'lightning' },
  ];
  const attestedRes = await invokeInMemory(server, {
    method: 'POST',
    url: '/api/v1/raid/submit',
    headers: { 'x-session-token': session.sessionToken },
    body: {
      accountId: session.accountId,
      handle: session.handle,
      chain: 'kaia',
      damage: 99999,
      raidTicket,
      combatLog: validLog,
    },
  });
  assert.equal(attestedRes.statusCode, 200);
  const attested = JSON.parse(attestedRes.text);
  assert.equal(attested.combatAttestation.attestationMode, 'hmac-ticket+combat-physics');
  assert.ok(attested.damageDealt < 6000);

  // Replaying the consumed raidTicket MUST fail with 400 ANTI_CHEAT_REPLAY_BLOCKED
  const replayRes = await invokeInMemory(server, {
    method: 'POST',
    url: '/api/v1/raid/submit',
    headers: { 'x-session-token': session.sessionToken },
    body: {
      accountId: session.accountId,
      handle: session.handle,
      chain: 'kaia',
      damage: 1200,
      raidTicket,
      combatLog: validLog,
    },
  });
  assert.equal(replayRes.statusCode, 400);
  assert.match(replayRes.text, /ANTI_CHEAT_REPLAY_BLOCKED/);

  // Ticketless fallback bypass attempt MUST fail closed (Q4M-SC-01)
  const ticketlessRes = await invokeInMemory(server, {
    method: 'POST',
    url: '/api/v1/raid/submit',
    headers: { 'x-session-token': session.sessionToken },
    body: {
      accountId: session.accountId,
      handle: session.handle,
      chain: 'kaia',
      damage: 2500,
      combatLog: validLog,
    },
  });
  assert.equal(ticketlessRes.statusCode, 400);
  assert.match(ticketlessRes.text, /ANTI_CHEAT_MISSING_RAID_TICKET/);

  // 2ms bot macro burst MUST fail with 400 ANTI_CHEAT_SPEEDHACK_MACRO_DETECTED & NOT burn the ticket until valid
  const macroTicket = await issueAuthedTicket(server, session);
  const macroRes = await invokeInMemory(server, {
    method: 'POST',
    url: '/api/v1/raid/submit',
    headers: { 'x-session-token': session.sessionToken },
    body: {
      accountId: session.accountId,
      handle: session.handle,
      chain: 'kaia',
      damage: 2500,
      raidTicket: macroTicket,
      combatLog: [
        { tMs: 10, skill: 'nova' },
        { tMs: 12, skill: 'nova' },
        { tMs: 14, skill: 'nova' },
        { tMs: 16, skill: 'nova' },
      ],
    },
  });
  assert.equal(macroRes.statusCode, 400);
  assert.match(macroRes.text, /ANTI_CHEAT_SPEEDHACK_MACRO_DETECTED/);

  // 8. Phase E Growth, SEO, Sonic FeeM metadata & Vanguard Social Quests (+6 Free Moves)
  for (const pathCheck of ['/feem-metadata.json', '/robots.txt', '/sitemap.xml', '/terms', '/privacy', '/audit']) {
    const r = await invokeInMemory(server, { method: 'GET', url: pathCheck });
    assert.equal(r.statusCode, 200, `Expected 200 on ${pathCheck}`);
  }
  const questRes = await invokeInMemory(server, {
    method: 'POST',
    url: '/api/v1/quests/claim',
    headers: { 'x-session-token': session.sessionToken },
    body: { accountId: session.accountId, questId: 'tg_channel' },
  });
  assert.equal(questRes.statusCode, 200);
  const questJson = JSON.parse(questRes.text);
  assert.equal(questJson.bonusFreeMoves, 3);

  // 9. Google Search Console SEO fixes (HEAD 200 + www 301 canonical with HSTS) & Top-3 Bounty endpoints
  const headRes = await invokeInMemory(server, { method: 'HEAD', url: '/' });
  assert.equal(headRes.statusCode, 200);
  const wwwRes = await invokeInMemory(server, {
    method: 'GET',
    url: '/terms',
    headers: { host: 'www.chronoraid.com' },
  });
  assert.equal(wwwRes.statusCode, 301);
  assert.equal(wwwRes.headers.location, 'https://chronoraid.com/terms');
  assert.match(wwwRes.headers['strict-transport-security'], /max-age=63072000/);

  const badHostRes = await invokeInMemory(server, {
    method: 'GET',
    url: '/',
    headers: { host: 'evil-phishing.example.com' },
  });
  assert.equal(badHostRes.statusCode, 400);

  const bountyRes = await invokeInMemory(server, { method: 'GET', url: '/api/v1/bounty/latest' });
  assert.equal(bountyRes.statusCode, 200);
  assert.ok(raid.playerRank >= 1);
  const funnelRes = await invokeInMemory(server, { method: 'GET', url: '/api/v1/metrics/funnel' });
  assert.equal(funnelRes.statusCode, 200);
  const funnel = JSON.parse(funnelRes.text);
  assert.equal(funnel.target_active_users_48h, 100);
  assert.ok(funnel.organic_active_raiders >= 1);

  // 10. Zero-Human AI & RSS Syndication endpoints (/llms.txt & /feed.xml)
  const llmsRes = await invokeInMemory(server, { method: 'GET', url: '/llms.txt' });
  assert.equal(llmsRes.statusCode, 200);
  assert.match(llmsRes.text, /0xf4bff9de75feae581ff663883915ef3fcb079f5b/);
  assert.match(llmsRes.text, /security-audit\.pdf/);
  const rssRes = await invokeInMemory(server, { method: 'GET', url: '/feed.xml' });
  assert.equal(rssRes.statusCode, 200);
  assert.match(rssRes.text, /pubsubhubbub\.appspot\.com/);

  // 11. v036 Passive-vs-Active Visitor Drop-off Telemetry, Intro Boss Prompt & Descending LiveOps Feed
  assert.match(uiRes.text, /introStrikePrompt/);
  assert.match(uiRes.text, /launchIntroFirstStrike/);

  const testStore = createGameStore({ forceMemory: true });
  await testStore.recordAgentRun({ role: 'growth-localizer', created_at: '20261221T174240Z', summary: 'old run' });
  await testStore.recordAgentRun({ role: 'ai-game-master', created_at: '20261225T000012Z', boss_rotated: true, summary: 'day 6 rotation' });
  await testStore.recordAgentRun({ role: 'growth-localizer', created_at: '20261225T181606Z', summary: 'latest run' });
  const testServer = createEngineServer({ store: testStore });

  const passiveRes = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/onboard',
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36' },
    body: { handle: 'PassiveLander01', locale: 'en-US', surface: 'web' },
  });
  assert.equal(passiveRes.statusCode, 200);
  const passiveSessObj = JSON.parse(passiveRes.text);
  assert.equal(passiveSessObj.isNewLander, true);

  await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/onboard',
    headers: { 'user-agent': 'Mozilla/5.0 (Applebot/0.1; +http://www.apple.com/go/applebot)' },
    body: { handle: 'CrawlerProbe01', locale: 'en-US' },
  });

  const activeOnboard = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/onboard',
    headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Mobile' },
    body: { handle: 'ActiveTgRaider01', locale: 'ko-KR', surface: 'telegram_miniapp' },
  });
  const activeSess = JSON.parse(activeOnboard.text);
  const activeTk = await issueAuthedTicket(testServer, activeSess);
  const activeSubmit = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/raid/submit',
    headers: { 'x-session-token': activeSess.sessionToken },
    body: {
      accountId: activeSess.accountId,
      handle: activeSess.handle,
      chain: 'kaia',
      damage: 2100,
      raidTicket: activeTk,
      combatLog: SAMPLE_COMBAT_LOG,
    },
  });
  assert.equal(activeSubmit.statusCode, 200);

  const v36FunnelRes = await invokeInMemory(testServer, { method: 'GET', url: '/api/v1/metrics/funnel' });
  const v36Funnel = JSON.parse(v36FunnelRes.text);
  assert.equal(v36Funnel.total_sessions_onboarded, 3);
  assert.equal(v36Funnel.human_sessions_onboarded, 2);
  assert.equal(v36Funnel.crawler_sessions_onboarded, 1);
  assert.equal(v36Funnel.active_sessions_with_raid, 1);
  assert.equal(v36Funnel.passive_lander_sessions, 1);
  assert.equal(v36Funnel.lander_to_raid_conversion_pct, 50);
  assert.equal(v36Funnel.passive_dropoff_pct, 50);
  assert.equal(v36Funnel.surfaces.web, 1);
  assert.equal(v36Funnel.surfaces.telegram_miniapp, 1);

  const feedRes = await invokeInMemory(testServer, { method: 'GET', url: '/api/v1/liveops/feed?limit=2' });
  const feedJson = JSON.parse(feedRes.text);
  assert.equal(feedJson.agent_runs.length, 2);
  assert.equal(feedJson.agent_runs[0].created_at, '20261225T181606Z');
  assert.equal(feedJson.agent_runs[1].created_at, '20261225T000012Z');

  // 12. v037 Dynamic 1200x630 PNG Scoreboard, Personalized /r/:id Receipt Meta, 2-Player Co-Op Pact, 1-Tap Wallet Bind, First-Blood & EV Radar
  const pngRes = await invokeInMemory(testServer, { method: 'GET', url: '/og/live-card.png?d=6&raider=ActiveTgRaider01&dmg=2100&rk=1' });
  assert.equal(pngRes.statusCode, 200);
  assert.equal(pngRes.headers['content-type'], 'image/png');
  assert.ok(pngRes.text.length > 500);

  const receiptRes = await invokeInMemory(testServer, {
    method: 'GET',
    url: `/r/${activeSess.accountId}?raider=ActiveTgRaider01&dmg=2100&rk=1`,
  });
  assert.equal(receiptRes.statusCode, 200);
  assert.match(receiptRes.text, /ActiveTgRaider01 dealt 2,100 DMG/);
  assert.match(receiptRes.text, /\/og\/live-card\.png\?/);

  const wingmanOnboard = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/onboard',
    headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605.1.15' },
    body: { handle: 'Wingman01', locale: 'en-US', pactInviter: activeSess.accountId },
  });
  const wingSess = JSON.parse(wingmanOnboard.text);
  assert.equal(wingSess.pactInviter, activeSess.accountId.toLowerCase());
  const wingTicket = await issueAuthedTicket(testServer, wingSess);
  const wingRaidRes = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/raid/submit',
    headers: { 'x-session-token': wingSess.sessionToken },
    body: {
      accountId: wingSess.accountId,
      handle: wingSess.handle,
      chain: 'sonic',
      damage: 2000,
      raidTicket: wingTicket,
      combatLog: [
        { tMs: 0, skill: 'lightning' },
        { tMs: 180, skill: 'nova' },
        { tMs: 390, skill: 'blade' },
      ],
    },
  });
  assert.equal(wingRaidRes.statusCode, 200);
  const wingRaid = JSON.parse(wingRaidRes.text);
  assert.equal(wingRaid.quota.bonusFreeMoves, 5);
  assert.ok(wingRaid.pactAssist && wingRaid.pactAssist.assistDamageMirrored >= 300);

  const sampleWallet = '0x1111111111111111111111111111111111111111';
  const bindRes = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/bind-wallet',
    headers: { 'x-session-token': wingSess.sessionToken },
    body: { accountId: wingSess.accountId, handle: wingSess.handle, chain: 'sonic', payoutWallet: sampleWallet },
  });
  assert.equal(bindRes.statusCode, 200);
  const bindJson = JSON.parse(bindRes.text);
  assert.equal(bindJson.bountyQualifiedRank, 1);
  assert.equal(bindJson.projectedDailyPayout, '1.0125 S');

  const fbRes = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/bounty/first-blood',
    headers: { 'x-session-token': wingSess.sessionToken },
    body: { accountId: wingSess.accountId, handle: wingSess.handle, chain: 'sonic', payoutWallet: sampleWallet },
  });
  assert.equal(fbRes.statusCode, 200);
  assert.equal(JSON.parse(fbRes.text).amountHuman, '0.0500 S');

  const evRes = await invokeInMemory(testServer, { method: 'GET', url: '/api/v1/bounty/ev-radar' });
  assert.equal(evRes.statusCode, 200);
  assert.equal(evRes.headers['access-control-allow-origin'], '*');
  const evJson = JSON.parse(evRes.text);
  assert.equal(evJson.contracts.relic_forge_fee_wei, '1000000000000000');
  assert.equal(evJson.bounty_ev.daily_top3_payouts.sonic.open_slots, 2);
  assert.equal(evJson.security_audit.formal_pdf, 'https://chronoraid.com/security-audit.pdf');

  // 13. v038 Multilingual & Ecosystem SSR SEO Landing Pages + Verified /contracts & /audit Proof Pages
  for (const [routePath, expectedPattern] of [
    ['/ko', /크로노레이드 아레나/],
    ['/ja', /クロノレイド・アリーナ/],
    ['/vi', /Game Web3 AI Boss Raid/],
    ['/sonic-game', /Sonic Mainnet Action RPG/],
    ['/kaia-game', /Kaia Mainnet Mini-Dapp RPG/],
    ['/telegram-mini-app', /Playable Telegram Mini App/],
    ['/contracts', /SOURCIFY EXACT_MATCH VERIFIED/],
    ['/audit', /QWEN 4MAX \+ GEMINI/],
  ]) {
    const r = await invokeInMemory(testServer, { method: 'GET', url: routePath });
    assert.equal(r.statusCode, 200, `Expected 200 on ${routePath}`);
    assert.match(r.text, expectedPattern);
  }
  const koCheck = await invokeInMemory(testServer, { method: 'GET', url: '/ko' });
  assert.match(koCheck.text, /<html lang="ko">/);
  assert.match(koCheck.text, /hreflang="ja"/);
  const sitemapCheck = await invokeInMemory(testServer, { method: 'GET', url: '/sitemap.xml' });
  assert.match(sitemapCheck.text, /https:\/\/chronoraid\.com\/sonic-game/);
  assert.match(sitemapCheck.text, /https:\/\/chronoraid\.com\/airdrop/);
  assert.match(sitemapCheck.text, /https:\/\/chronoraid\.com\/audit/);
  assert.match(sitemapCheck.text, /https:\/\/chronoraid\.com\/security-audit\.pdf/);
  assert.ok(v36Funnel.social_audience && v36Funnel.social_audience.x_username === 'chronoraidarena');

  // 14. v040 + v045 Above-the-Fold $CHRONO Genesis Airdrop Portal (/airdrop), 1-Tap Raid/Quest Unlocks & 0-Sig Checker
  const airdropPageRes = await invokeInMemory(testServer, { method: 'GET', url: '/airdrop' });
  assert.equal(airdropPageRes.statusCode, 200);
  assert.match(airdropPageRes.text, /Free 12,500 \$CHRONO Genesis Airdrop Checker/);
  assert.match(airdropPageRes.text, /class="phone-frame airdrop-first"/);
  assert.match(airdropPageRes.text, /btnAirdropQuickRaid/);
  assert.match(airdropPageRes.text, /btnAirdropQuickQuest/);
  assert.match(airdropPageRes.text, /airdropPortalCard/);
  assert.match(airdropPageRes.text, /Dual-AI Audited/);

  const sybilWallet = '0x000000000000000000000000000000000000dead';
  const sybilCheck = await invokeInMemory(testServer, {
    method: 'GET',
    url: `/api/v1/airdrop/check?wallet=${sybilWallet}`,
  });
  assert.equal(sybilCheck.statusCode, 200);
  assert.equal(sybilCheck.headers['access-control-allow-origin'], '*');
  const sybilJson = JSON.parse(sybilCheck.text);
  assert.equal(sybilJson.chains.sonic.walletLivenessOk, false);
  assert.equal(sybilJson.chains.kaia.walletLivenessOk, false);

  const preRaidClaim = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/airdrop/claim-voucher',
    headers: { 'x-session-token': passiveSessObj.sessionToken },
    body: { accountId: passiveSessObj.accountId, chain: 'sonic', payoutWallet: sampleWallet },
  });
  assert.equal(preRaidClaim.statusCode, 400);
  assert.match(preRaidClaim.text, /STEP_1_INCOMPLETE/);

  const preQuestClaim = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/airdrop/claim-voucher',
    headers: { 'x-session-token': wingSess.sessionToken },
    body: { accountId: wingSess.accountId, chain: 'sonic', payoutWallet: sampleWallet },
  });
  assert.equal(preQuestClaim.statusCode, 400);
  assert.match(preQuestClaim.text, /STEP_2_INCOMPLETE/);

  await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/quests/claim',
    headers: { 'x-session-token': wingSess.sessionToken },
    body: { accountId: wingSess.accountId, questId: 'tg_channel' },
  });
  const okCheck = await invokeInMemory(testServer, {
    method: 'GET',
    url: `/api/v1/airdrop/check?wallet=${sampleWallet}&accountId=${wingSess.accountId}&referrer=${activeSess.accountId}`,
    headers: { 'x-session-token': wingSess.sessionToken },
  });
  assert.equal(okCheck.headers['access-control-allow-origin'], undefined);
  const okJson = JSON.parse(okCheck.text);
  assert.equal(okJson.chains.sonic.readyToClaimNow, true);
  assert.equal(okJson.chains.kaia.readyToClaimNow, true);
  assert.equal(okJson.chains.sonic.totalAllocationChrono, 15000);

  for (const targetChain of ['sonic', 'kaia']) {
    const vRes = await invokeInMemory(testServer, {
      method: 'POST',
      url: '/api/v1/airdrop/claim-voucher',
      headers: { 'x-session-token': wingSess.sessionToken },
      body: {
        accountId: wingSess.accountId,
        chain: targetChain,
        payoutWallet: sampleWallet,
        referrer: activeSess.accountId,
      },
    });
    assert.equal(vRes.statusCode, 200);
    const vJson = JSON.parse(vRes.text);
    assert.equal(vJson.voucher.voucher_kind, 'chrono_genesis_airdrop');
    assert.equal(vJson.voucher.total_claimant_human, '15,000 CHRONO');
  }

  // 15. v042 Personalized /airdrop/0x... Viral Eligibility Badge Cards & /og/airdrop-card.png
  const badgePngRes = await invokeInMemory(testServer, {
    method: 'GET',
    url: `/og/airdrop-card.png?wallet=${sampleWallet}`,
  });
  assert.equal(badgePngRes.statusCode, 200);
  assert.equal(badgePngRes.headers['content-type'], 'image/png');
  assert.ok(badgePngRes.text.length > 500);

  const badgeHtmlRes = await invokeInMemory(testServer, {
    method: 'GET',
    url: `/airdrop/${sampleWallet}`,
  });
  assert.equal(badgeHtmlRes.statusCode, 200);
  assert.match(badgeHtmlRes.text, /class="phone-frame airdrop-first"/);
  assert.match(badgeHtmlRes.text, /Qualifies for 15,000 \$CHRONO/);
  assert.match(badgeHtmlRes.text, /\/og\/airdrop-card\.png\?wallet=0x111111/);

  // 16. v043 Qwen 4Max Security Remediations (Q4M-FE-01, Q4M-FE-03, Q4M-FE-04, Q4M-SC-03)
  const attackerWallet = '0x9999999999999999999999999999999999999999';

  // 16a. Unauthenticated hijack attempt against Wingman01's accountId MUST return 403
  const unauthHijack = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/bind-wallet',
    body: { accountId: wingSess.accountId, handle: 'Wingman01', chain: 'sonic', payoutWallet: attackerWallet },
  });
  assert.equal(unauthHijack.statusCode, 403);
  assert.match(unauthHijack.text, /SESSION_AUTH_REQUIRED/);

  // 16b. Unauthenticated handle collision on /api/v1/session/onboard MUST isolate BOTH accountId AND handle, and NEVER redirect victim's leaderboard payout_wallet!
  const collisionOnboard = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/onboard',
    body: { handle: 'Wingman01', locale: 'en-US' },
  });
  assert.equal(collisionOnboard.statusCode, 200);
  const collisionSess = JSON.parse(collisionOnboard.text);
  assert.notEqual(collisionSess.accountId, wingSess.accountId);
  assert.notEqual(collisionSess.handle, 'Wingman01');
  assert.equal(collisionSess.payoutWallet, '');

  // Even if attacker passes handle: 'Wingman01' in body to bind-wallet with their own valid token, Wingman01's Top-3 podium payout MUST remain locked to sampleWallet!
  const attackerBindOwn = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/bind-wallet',
    headers: { 'x-session-token': collisionSess.sessionToken },
    body: { accountId: collisionSess.accountId, handle: 'Wingman01', chain: 'sonic', payoutWallet: attackerWallet },
  });
  assert.equal(attackerBindOwn.statusCode, 200);
  const lbAfterAttackRes = await invokeInMemory(testServer, { method: 'GET', url: '/api/v1/leaderboard' });
  const lbAfterAttack = JSON.parse(lbAfterAttackRes.text);
  const wingLeaderRow = lbAfterAttack.leaders.find((r) => r.handle === 'Wingman01');
  assert.equal(wingLeaderRow.payout_wallet, sampleWallet);

  // 16c. Even with valid sessionToken, payoutWallet is immutable once bound (PAYOUT_WALLET_ALREADY_LOCKED)
  const overwriteBind = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/bind-wallet',
    headers: { 'x-session-token': wingSess.sessionToken },
    body: { accountId: wingSess.accountId, handle: 'Wingman01', chain: 'sonic', payoutWallet: attackerWallet },
  });
  assert.equal(overwriteBind.statusCode, 400);
  assert.match(overwriteBind.text, /PAYOUT_WALLET_ALREADY_LOCKED/);

  // 16d. Unpaid activate-pass without txHash MUST return 402; single-use txHash replay MUST return 400
  const unpaidPass = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/activate-pass',
    headers: { 'x-session-token': wingSess.sessionToken },
    body: { accountId: wingSess.accountId },
  });
  assert.equal(unpaidPass.statusCode, 402);

  const mockPassTx = '0x' + 'ab'.repeat(32);
  const paidPass = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/activate-pass',
    headers: { 'x-session-token': wingSess.sessionToken },
    body: { accountId: wingSess.accountId, txHash: mockPassTx, chainId: 146 },
  });
  assert.equal(paidPass.statusCode, 200);

  const replayPass = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/activate-pass',
    headers: { 'x-session-token': activeSess.sessionToken },
    body: { accountId: activeSess.accountId, txHash: mockPassTx, chainId: 146 },
  });
  assert.equal(replayPass.statusCode, 400);
  assert.match(replayPass.text, /PASS_TX_ALREADY_CONSUMED/);

  // 16e. SSR RegExp `$` replacement pattern injection (`$`<script>`) MUST be safely stripped/escaped
  const ssrInjectRes = await invokeInMemory(testServer, {
    method: 'GET',
    url: `/r/${wingSess.accountId}?raider=${encodeURIComponent("$`<script>alert(1)</script>")}&dmg=5000`,
  });
  assert.equal(ssrInjectRes.statusCode, 200);
  assert.equal(ssrInjectRes.text.includes('<script>alert(1)</script>'), false);

  // 16f. Formal Dual-AI Security Audit PDF (/security-audit.pdf) served directly with zero CAPTCHA gate
  const pdfRes = await invokeInMemory(testServer, { method: 'GET', url: '/security-audit.pdf' });
  assert.equal(pdfRes.statusCode, 200);
  assert.equal(pdfRes.headers['content-type'], 'application/pdf');
  assert.equal(pdfRes.headers['access-control-allow-origin'], '*');
  assert.ok(pdfRes.text.startsWith('%PDF-1.4'));

  // 17. v045 Zero-Wallet-Connect Gasless Push Claim (/api/v1/airdrop/gasless-push): session-gated + single-claim anti-replay
  const unauthGasless = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/airdrop/gasless-push',
    body: { accountId: wingSess.accountId, chain: 'sonic', payoutWallet: sampleWallet },
  });
  assert.equal(unauthGasless.statusCode, 403);

  const okGasless = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/airdrop/gasless-push',
    headers: { 'x-session-token': wingSess.sessionToken },
    body: { accountId: wingSess.accountId, chain: 'sonic', payoutWallet: sampleWallet },
  });
  assert.equal(okGasless.statusCode, 200);
  const okGaslessJson = JSON.parse(okGasless.text);
  assert.equal(okGaslessJson.status, 'pushed_onchain');
  assert.equal(okGaslessJson.amount_human, '2,500 CHRONO');
  assert.match(okGaslessJson.tx_hash, /^0x[0-9a-f]{64}$/);

  const replayGasless = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/airdrop/gasless-push',
    headers: { 'x-session-token': wingSess.sessionToken },
    body: { accountId: wingSess.accountId, chain: 'sonic', payoutWallet: sampleWallet },
  });
  assert.equal(replayGasless.statusCode, 400);
  assert.match(replayGasless.text, /GASLESS_PUSH_ALREADY_CLAIMED/);

  // 18. v048 /chrono.tokenlist.json, /token SSR hub, and /api/v1/armory/status + 7-day Daily Raid Streak
  const tlRes = await invokeInMemory(testServer, { method: 'GET', url: '/chrono.tokenlist.json' });
  assert.equal(tlRes.statusCode, 200);
  assert.equal(tlRes.headers['access-control-allow-origin'], '*');
  const tlJson = JSON.parse(tlRes.text);
  assert.equal(tlJson.tokens.length, 2);
  assert.deepEqual(
    tlJson.tokens.map((t) => t.chainId).sort((a, b) => a - b),
    [146, 8217]
  );

  const tokPage = await invokeInMemory(testServer, { method: 'GET', url: '/token' });
  assert.equal(tokPage.statusCode, 200);
  assert.match(tokPage.headers['content-security-policy'], /script-src 'self' 'nonce-/);
  assert.match(tokPage.text, /4,000\+ Wallets/);
  assert.match(tokPage.text, /chrono\.tokenlist\.json/);

  const armRes = await invokeInMemory(testServer, {
    method: 'GET',
    url: `/api/v1/armory/status?accountId=${wingSess.accountId}&chain=sonic`,
    headers: { 'x-session-token': wingSess.sessionToken },
  });
  assert.equal(armRes.statusCode, 200);
  assert.match(armRes.headers['content-type'], /application\/json/);
  const armJson = JSON.parse(armRes.text);
  assert.equal(armJson.raidStreakDays, 1);
  assert.equal(armJson.raidStreakMult, 1.0);
  assert.equal(armJson.nextDayStreakMult, 1.1);

  // 19. v052 Qwen 4Max Delta Remediations (Q4M-DL-02, 03, 20, 37, 38, 39, 40)
  // 19a. Dual-chain gasless double-push (Sonic -> Kaia) MUST be blocked (Q4M-DL-03)
  const crossChainGasless = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/airdrop/gasless-push',
    headers: { 'x-session-token': wingSess.sessionToken },
    body: { accountId: wingSess.accountId, chain: 'kaia', payoutWallet: sampleWallet },
  });
  assert.equal(crossChainGasless.statusCode, 400);
  assert.match(crossChainGasless.text, /GASLESS_PUSH_ALREADY_CLAIMED/);

  // 19b. Push + Self-Claim double-dip MUST be blocked once gasless-push succeeded, AND /api/v1/airdrop/check MUST reflect readyToClaimNow=false (Q4M-DL-02)
  const postPushCheck = await invokeInMemory(testServer, {
    method: 'GET',
    url: `/api/v1/airdrop/check?wallet=${sampleWallet}&accountId=${wingSess.accountId}`,
    headers: { 'x-session-token': wingSess.sessionToken },
  });
  assert.equal(postPushCheck.statusCode, 200);
  const postPushCheckJson = JSON.parse(postPushCheck.text);
  assert.equal(postPushCheckJson.chains.sonic.hasClaimedGenesis, true);
  assert.equal(postPushCheckJson.chains.sonic.readyToClaimNow, false);
  assert.equal(postPushCheckJson.chains.kaia.readyToClaimNow, false);

  const postPushSelfClaim = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/airdrop/claim-voucher',
    headers: { 'x-session-token': wingSess.sessionToken },
    body: { accountId: wingSess.accountId, chain: 'sonic', payoutWallet: sampleWallet },
  });
  assert.equal(postPushSelfClaim.statusCode, 400);
  assert.match(postPushSelfClaim.text, /WALLET_ALREADY_RECEIVED_GASLESS_CHRONO_PUSH/);

  // 19c. Unauthenticated accountId probing on /api/v1/airdrop/check & /api/v1/armory/status MUST return 403 (Q4M-DL-40)
  const unauthAcctAirdrop = await invokeInMemory(testServer, {
    method: 'GET',
    url: `/api/v1/airdrop/check?wallet=${sampleWallet}&accountId=${wingSess.accountId}`,
  });
  assert.equal(unauthAcctAirdrop.statusCode, 403);

  const unauthAcctArmory = await invokeInMemory(testServer, {
    method: 'GET',
    url: `/api/v1/armory/status?accountId=${wingSess.accountId}&chain=sonic`,
  });
  assert.equal(unauthAcctArmory.statusCode, 403);

  // 19d. Malformed wallet on /api/v1/bounty/claimable MUST return 400 (Q4M-DL-39)
  const badClaimable = await invokeInMemory(testServer, {
    method: 'GET',
    url: '/api/v1/bounty/claimable?wallet=not-an-evm-wallet',
  });
  assert.equal(badClaimable.statusCode, 400);
  assert.match(badClaimable.headers['content-type'], /application\/json/);

  // 19e. Concurrent bindPayoutWallet race on same accountId MUST lock cleanly to first winner & reject second (Q4M-DL-20)
  const raceOnboard = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/onboard',
    body: { handle: 'RaceLockTester', locale: 'en-US' },
  });
  const raceSess = JSON.parse(raceOnboard.text);
  const wA = '0x2222222222222222222222222222222222222222';
  const wB = '0x3333333333333333333333333333333333333333';
  const [race1, race2] = await Promise.all([
    invokeInMemory(testServer, {
      method: 'POST',
      url: '/api/v1/session/bind-wallet',
      headers: { 'x-session-token': raceSess.sessionToken },
      body: { accountId: raceSess.accountId, chain: 'sonic', payoutWallet: wA },
    }),
    invokeInMemory(testServer, {
      method: 'POST',
      url: '/api/v1/session/bind-wallet',
      headers: { 'x-session-token': raceSess.sessionToken },
      body: { accountId: raceSess.accountId, chain: 'sonic', payoutWallet: wB },
    }),
  ]);
  const statuses = [race1.statusCode, race2.statusCode].sort();
  assert.deepEqual(statuses, [200, 400]);

  // 19f. SSR pages (/audit, /token, /contracts) enforce strict style-src nonce without unsafe-inline (Q4M-DL-37)
  assert.match(tokPage.headers['content-security-policy'], /style-src 'self' 'nonce-/);
  assert.equal(tokPage.headers['content-security-policy'].includes("'unsafe-inline'"), false);

  // 20. v057 Relic Overdrive +5 Raid Refill Quota & HTTP 402 Structured Refill Payload
  assert.equal(armJson.relicBonusMoves, 0);
  assert.ok(armJson.effectiveFreeCap >= 5);
  assert.ok(armJson.remainingFreeMoves >= 0);

  const capOnboard = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/onboard',
    body: { handle: 'CapRefillTester', locale: 'en-US' },
  });
  const capSess = JSON.parse(capOnboard.text);
  assert.equal(capSess.relicBonusMoves, 0);
  assert.equal(capSess.effectiveFreeCap, 5);
  let preserved402Ticket = '';
  for (let m = 0; m < 6; m++) {
    const tkRes = await invokeInMemory(testServer, {
      method: 'POST',
      url: '/api/v1/raid/start',
      headers: { 'x-session-token': capSess.sessionToken },
      body: { accountId: capSess.accountId, chain: 'sonic' },
    });
    const tk = JSON.parse(tkRes.text);
    const subRes = await invokeInMemory(testServer, {
      method: 'POST',
      url: '/api/v1/raid/submit',
      headers: { 'x-session-token': capSess.sessionToken },
      body: {
        accountId: capSess.accountId,
        chain: 'sonic',
        damage: 900,
        payoutWallet: '0x4444444444444444444444444444444444444444',
        raidTicket: tk.raidTicket,
        combatLog: [
          { tMs: 120, skill: 'lightning' },
          { tMs: 360, skill: 'blade' },
        ],
      },
    });
    if (m < 5) {
      assert.equal(subRes.statusCode, 200);
    } else {
      assert.equal(subRes.statusCode, 402);
      const err402 = JSON.parse(subRes.text);
      assert.equal(err402.code, 'FREE_GAS_CAP_REACHED');
      assert.equal(err402.relicRefillMoves, 5);
      assert.equal(err402.relicForgeFeeNative, '0.001');
      assert.equal(err402.ticketPreserved, true);
      preserved402Ticket = tk.raidTicket;
    }
  }

  // 21. v058 Qwen 4Max Delta Security Remediations (Q4M-V58-09..14, 37, 43, 46, 48)
  // 21a. GET /api/v1/armory/status MUST be 100% read-only (never auto-binds arbitrary ?wallet= or inflates relicBonusMoves)
  const unverifiedProbeWallet = '0x5555555555555555555555555555555555555555';
  const roArmRes = await invokeInMemory(testServer, {
    method: 'GET',
    url: `/api/v1/armory/status?wallet=${unverifiedProbeWallet}&accountId=${capSess.accountId}&chain=sonic&refresh=1`,
    headers: { 'x-session-token': capSess.sessionToken },
  });
  assert.equal(roArmRes.statusCode, 200);
  const roArmJson = JSON.parse(roArmRes.text);
  assert.equal(roArmJson.walletOwnershipVerified, false);
  assert.equal(roArmJson.relicBonusMoves, 0);
  const savedCapSess = await testStore.getSession(capSess.accountId);
  assert.equal(savedCapSess.payout_wallet, '', 'GET /api/v1/armory/status & unverified raid/submit MUST NOT lock payout_wallet');

  // 21b. POST /api/v1/session/verify-relic-tx verifies & consumes single-use txHash, locks verified payoutWallet, unlocks +5 Overdrive Raids,
  // and allows retrying the EXACT preserved raidTicket from HTTP 402 without re-issuing!
  const relicOwnerWallet = '0x6666666666666666666666666666666666666666';
  const mockRelicTx = '0x' + 'cd'.repeat(32);
  const vrRes = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/verify-relic-tx',
    headers: { 'x-session-token': capSess.sessionToken },
    body: {
      accountId: capSess.accountId,
      txHash: mockRelicTx,
      chainId: 146,
      payerWallet: relicOwnerWallet,
    },
  });
  assert.equal(vrRes.statusCode, 200);
  const vrJson = JSON.parse(vrRes.text);
  assert.equal(vrJson.walletOwnershipVerified, true);
  assert.equal(vrJson.relicBonusMoves, 5);
  assert.equal(vrJson.effectiveFreeCap, 10);
  assert.equal(vrJson.remainingFreeMoves, 5);

  const replayRelicRes = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/verify-relic-tx',
    headers: { 'x-session-token': capSess.sessionToken },
    body: {
      accountId: capSess.accountId,
      txHash: mockRelicTx,
      chainId: 146,
      payerWallet: relicOwnerWallet,
    },
  });
  assert.equal(replayRelicRes.statusCode, 400);
  assert.match(replayRelicRes.text, /RELIC_TX_ALREADY_CONSUMED/);

  const retryPreservedRes = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/raid/submit',
    headers: { 'x-session-token': capSess.sessionToken },
    body: {
      accountId: capSess.accountId,
      chain: 'sonic',
      damage: 900,
      raidTicket: preserved402Ticket,
      combatLog: [
        { tMs: 120, skill: 'lightning' },
        { tMs: 360, skill: 'blade' },
      ],
    },
  });
  assert.equal(retryPreservedRes.statusCode, 200, 'Preserved 402 raidTicket must settle cleanly after +5 Relic Refill');

  // 21c. CLI preview sandbox sessions cannot claim First-Blood, Airdrop vouchers, Gasless Pushes, or Social Quests
  const cliOnboard = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/onboard',
    headers: { 'user-agent': 'ChronoRaid-CLI/0.58' },
    body: { handle: 'CLIRaider99', locale: 'en-US', surface: 'cli' },
  });
  const cliSess = JSON.parse(cliOnboard.text);
  assert.equal(cliSess.surface, 'cli');
  const cliTk = await issueAuthedTicket(testServer, cliSess);
  const cliRaid = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/raid/submit',
    headers: { 'x-session-token': cliSess.sessionToken, 'user-agent': 'ChronoRaid-CLI/0.58' },
    body: {
      accountId: cliSess.accountId,
      chain: 'sonic',
      surface: 'cli',
      damage: 1800,
      raidTicket: cliTk,
      combatLog: SAMPLE_COMBAT_LOG,
    },
  });
  assert.equal(cliRaid.statusCode, 200);
  const cliQuest = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/quests/claim',
    headers: { 'x-session-token': cliSess.sessionToken },
    body: { accountId: cliSess.accountId, questId: 'tg_channel' },
  });
  assert.equal(cliQuest.statusCode, 403);
  const cliFb = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/bounty/first-blood',
    headers: { 'x-session-token': cliSess.sessionToken },
    body: { accountId: cliSess.accountId, chain: 'sonic', payoutWallet: '0x7777777777777777777777777777777777777777' },
  });
  assert.equal(cliFb.statusCode, 400);

  // 21d. Bogus non-existent pactInviter address is rejected; cross-site cookie CSRF is blocked; zero sessionStorage token persistence
  const fakeInviterOnboard = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/onboard',
    body: { handle: 'BogusPactTest', pactInviter: '0x8888888888888888888888888888888888888888' },
  });
  assert.equal(JSON.parse(fakeInviterOnboard.text).pactInviter, '');

  const csrfRes = await invokeInMemory(testServer, {
    method: 'POST',
    url: '/api/v1/session/bind-wallet',
    headers: {
      cookie: `chronoraid_st=${capSess.sessionToken}`,
      'sec-fetch-site': 'cross-site',
      origin: 'https://evil.example',
    },
    body: { accountId: capSess.accountId, chain: 'sonic', payoutWallet: relicOwnerWallet },
  });
  assert.equal(csrfRes.statusCode, 403);
  assert.match(csrfRes.text, /CSRF_CROSS_SITE_BLOCKED/);
  assert.equal(/sessionStorage\.setItem\(['"]chronoraid_st['"]/.test(rawHtmlFile), false, 'sessionToken must not be stored in sessionStorage');
});
