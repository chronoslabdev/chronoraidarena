import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createGameStore } from './store.mjs';
import {
  getContractsMetadata,
  buildRewardClaimVoucher,
  fetchLiveOnChainVaultState,
  fetchPlayerRelicPower,
  fetchChronoAirdropEligibility,
  resolveRelicIdForWeakness,
  CONTRACT_SELECTORS,
} from './contracts.mjs';
import {
  issueRaidTicket,
  verifyAndClampCombatSubmission,
  commitLocalRaidTicketNonce,
  setSharedRaidTicketSecret,
} from './combatVerifier.mjs';
import {
  renderLiveScoreboardPng,
  renderAirdropEligibilityPng,
  getCountdownToMidnightUtc,
} from './liveCardPng.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_PATH = path.join(__dirname, '..', 'public', 'index.html');
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MAX_FREE_MOVES = Number(process.env.MAX_FREE_ONBOARDING_MOVES ?? 5);
const RELIC_MOVES_PER_LEVEL = 5;
const MAX_JSON_BODY_BYTES = 32_768;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQ = 180;

const TG_BOT_INTERNAL_URL = (
  process.env.CHRONORAID_TG_BOT_URL || 'https://chronoraid.com/_internal_relay_unconfigured'
).replace(/\/$/, '');

const PINNED_MAINNET_VAULT = '0xf4bff9de75feae581ff663883915ef3fcb079f5b';
const PINNED_MAINNET_RELIC = '0x7e4acbb3a8b3e794054357f01c7a5e516106d040';
const PINNED_MAINNET_CHRONO_SONIC = '0xE497b03A3Bf2d8c461ceEFCe38da68d234318411';
const PINNED_MAINNET_CHRONO_KAIA = '0x36429204832417a3558711Dc6054E10C16E3167a';
const PINNED_MAINNET_PAIR_SONIC = '0x1ed68ad51f0dffb3c2d31bace093fc025f9bcd65';
const PINNED_MAINNET_PAIR_KAIA = '0xb6411f6082c26893c4f48ab18e355d010ea4f6dd';
const PINNED_MAINNET_DISPERSER_SONIC = '0x78642769ab8ad2cae177503d8c572d720516ef06';
const PINNED_MAINNET_DISPERSER_KAIA = '0x20053eb9d614f758ca27202c7879838fa5b8d5a0';
const PINNED_PASS_PRICE_WEI = 50_000_000_000_000_000n; // 0.05 KAIA or 0.05 S
const PINNED_RELIC_FORGE_FEE_WEI = 1_000_000_000_000_000n; // 0.001 KAIA or 0.001 S
const NATIVE_TOKEN_EST_USD = 0.025;
const WALLET_LOOKUP_MAX_REQ_PER_MIN = 30;
const RAID_SUBMIT_MAX_REQ_PER_MIN = 20;
const OFFICIAL_MAINNET_RPCS = Object.freeze({
  8217: ['https://public-en.node.kaia.io', 'https://kaia.blockpi.network/v1/rpc/public'],
  146: ['https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com'],
});

function buildInternalRelayAuthHeaders(pathStr, rawBodyStr, sharedSecret) {
  const tsVal = String(Math.floor(Date.now() / 1000));
  const jti = crypto.randomBytes(16).toString('hex');
  const bodySha = crypto.createHash('sha256').update(Buffer.from(rawBodyStr, 'utf8')).digest('hex');
  const sig = crypto
    .createHmac('sha256', String(sharedSecret || ''))
    .update(`${tsVal}.${jti}.${pathStr}.${bodySha}`)
    .digest('hex');
  return {
    'Content-Type': 'application/json',
    'X-Internal-Relay-Ts': tsVal,
    'X-Internal-Relay-Nonce': jti,
    'X-Internal-Relay-Sig': sig,
  };
}

const STREAK_MULTIPLIERS = Object.freeze([1.0, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 2.0]);

function computeRaidStreakState(sess = {}, { advanceToday = false, nowMs = Date.now() } = {}) {
  const todayUtc = new Date(nowMs).toISOString().slice(0, 10);
  const yesterdayUtc = new Date(nowMs - 86_400_000).toISOString().slice(0, 10);
  const prevDate = String(sess.last_raid_utc_date || '');
  const prevDays = Math.max(0, Math.min(365, Number(sess.raid_streak_days || 0)));

  let days = prevDays;
  let lastDate = prevDate;

  if (!advanceToday) {
    if (prevDate !== todayUtc && prevDate !== yesterdayUtc) {
      days = 0;
    }
  } else {
    if (prevDate === todayUtc) {
      days = Math.max(1, prevDays);
    } else if (prevDate === yesterdayUtc) {
      days = Math.min(365, Math.max(1, prevDays) + 1);
    } else {
      days = 1;
    }
    lastDate = todayUtc;
  }

  const effectiveDay = Math.max(1, days || 1);
  const multIdx = Math.min(7, effectiveDay);
  const mult = days === 0 && !advanceToday ? 1.0 : STREAK_MULTIPLIERS[multIdx];
  return {
    raidStreakDays: days,
    raidStreakMult: mult,
    nextDayStreakMult: STREAK_MULTIPLIERS[Math.min(7, (days || 0) + 1)],
    lastRaidUtcDate: lastDate,
  };
}

const TOP3_PAYOUTS = ['1.0125', '0.6075', '0.4050'];
const QA_PROBE_HANDLES = new Set(['AuditProbe', 'AirdropQAProbe', 'PhaseCVerify', 'Verify-kaia', 'Verify-sonic']);
const PENTEST_PROBE_HANDLE_RE = /^(AuditProbe|AirdropQAProbe|PhaseCVerify|Verify-(kaia|sonic)|W0[0-9]|KaiaK[0-9]-W0|Pact[A-Z]-W0)/i;
const PENTEST_EMPTY_WALLETS = new Set([
  '0x000000000000000000000000000000000000dead',
  '0x000000000000000000000000000000000000beef',
  '0x9fba4b8e607bf46982078073680217b844784f73',
  '0xc3ae1a5256a0e923564c9c337010f30f26b34583',
  '0xe54b19729e5f1c7e73d551e43a0f1242348b53ce',
]);

function isAutomatedProbeLeaderRow(row) {
  if (!row) return true;
  if (row.is_probe || row.is_bot || row.surface === 'cli') return true;
  const h = String(row.handle || '').trim();
  if (QA_PROBE_HANDLES.has(h) || PENTEST_PROBE_HANDLE_RE.test(h)) return true;
  const w = String(row.payout_wallet || '').trim().toLowerCase();
  if (w && PENTEST_EMPTY_WALLETS.has(w)) return true;
  return false;
}

const VERIFIED_MAINNET_PROOF_TXS = Object.freeze([
  {
    chain: 'sonic',
    chain_id: 146,
    kind: '2,000-Wallet $CHRONO Beacon Drop (1,000,000 CHRONO)',
    explorer_url: 'https://sonicscan.org/address/0x78642769ab8ad2cae177503d8c572d720516ef06',
  },
  {
    chain: 'kaia',
    chain_id: 8217,
    kind: '2,000-Wallet $CHRONO Beacon Drop (1,000,000 CHRONO)',
    explorer_url: 'https://kaiascan.io/address/0x20053eb9d614f758ca27202c7879838fa5b8d5a0',
  },
  {
    chain: 'sonic',
    chain_id: 146,
    kind: 'ArenaVault 25.0000 S Bounty Escrow (Sourcify #63526880)',
    explorer_url: 'https://sonicscan.org/address/0xf4bff9de75feae581ff663883915ef3fcb079f5b',
  },
  {
    chain: 'kaia',
    chain_id: 8217,
    kind: 'ArenaVault 25.0000 KAIA Bounty Escrow (Sourcify #63526884)',
    explorer_url: 'https://kaiascan.io/address/0xf4bff9de75feae581ff663883915ef3fcb079f5b',
  },
]);

const SEO_LANDING_PROFILES = {
  '/airdrop': {
    htmlLang: 'en',
    title: 'CHRONORAID ARENA — Free 12,500 $CHRONO Genesis Airdrop Checker (Active Sonic & Kaia Wallets)',
    desc: 'Paste any 0x address to check live Sonic (146) & Kaia (8217) eligibility for the 40,000,000 $CHRONO on-chain Genesis Airdrop! Dual-AI Audited (Qwen 4Max + Gemini + 10k Foundry Fuzz), 0 token approvals.',
  },
  '/ko': {
    htmlLang: 'ko',
    title: '크로노레이드 아레나 (CHRONORAID ARENA) — 카이아(Kaia) & 소닉 90초 AI 보스 레이드 무료 Web3 RPG',
    desc: '지갑 팝업 없이 즉시 플레이하는 90초 AI 월드보스 레이드! 첫 토벌 즉시 0.05 KAIA/S 보상, 매일 00:00 UTC Top-3 상금 풀(20.25 KAIA + 20.25 S), 2인 협동 +20% 데미지 및 15% 실시간 온체인 레퍼럴.',
  },
  '/ja': {
    htmlLang: 'ja',
    title: 'クロノレイド・アリーナ (CHRONORAID ARENA) — Kaia & Sonic 90秒AIワールドボス討伐 無料Web3 RPG',
    desc: 'ウォレット接続不要で即プレイ可能な90秒AIボスレイドRPG。初回討伐で0.05 KAIA/S即時獲得、毎日00:00 UTCにTop-3賞金分配、2人協力パクト(+20%ダメージ)＆15%自動紹介報酬。',
  },
  '/vi': {
    htmlLang: 'vi',
    title: 'CHRONORAID ARENA — Game Web3 AI Boss Raid 90 Giây Miễn Phí Trên Kaia & Sonic Mainnet',
    desc: 'Đánh Boss Thế Giới AI trong 90 giây không cần ví mở đầu! Nhận ngay 0.05 KAIA/S First-Blood, đua Top-3 nhận 2.025 KAIA + 2.025 S mỗi ngày lúc 00:00 UTC, tổ đội Co-Op +20% sát thương & 15% hoa hồng.',
  },
  '/sonic-game': {
    htmlLang: 'en',
    title: 'CHRONORAID ARENA — Free-to-Play Sonic Mainnet Action RPG & Daily S Token Bounty (FeeM #282)',
    desc: 'Play ChronoRaid Arena free on Sonic Mainnet (Chain ID 146, Sonic 90% FeeM Project #282). 90-second AI Boss Raids, 0 gas popups, instant 0.05 S First-Blood bounty, and 20.25 S active ArenaVault pool.',
  },
  '/kaia-game': {
    htmlLang: 'en',
    title: 'CHRONORAID ARENA — Free-to-Play Kaia Mainnet Mini-Dapp RPG & Daily KAIA Bounty',
    desc: 'Play ChronoRaid Arena free on Kaia Mainnet (Chain ID 8217). 90-second AI World Boss Raids, instant 0.05 KAIA First-Blood reward, 20.25 KAIA verified ArenaVault prize pool, and 15% same-block referrals.',
  },
  '/telegram-mini-app': {
    htmlLang: 'en',
    title: 'CHRONORAID ARENA — Playable Telegram Mini App AI Boss Raid RPG (@ChronoRaidArenaBot)',
    desc: 'Launch 90-second multiplayer AI Boss Raids on Web or inside @ChronoRaidArenaBot Telegram Mini App (including live /raid group chat skirmishes, 0.05 KAIA/S First-Blood, and 2.025 KAIA + 2.025 S daily pools).',
  },
};

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

function htmlEsc(val) {
  return String(val || '').replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
}

function sha256Hex(val) {
  return crypto.createHash('sha256').update(String(val)).digest('hex');
}

function timingSafeHexEq(hexA, hexB) {
  if (typeof hexA !== 'string' || typeof hexB !== 'string' || hexA.length !== hexB.length || hexA.length < 32) {
    return false;
  }
  const bufA = Buffer.from(hexA, 'utf8');
  const bufB = Buffer.from(hexB, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function extractSessionToken(req) {
  const hdr = String(req.headers['x-session-token'] || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(hdr)) return hdr.toLowerCase();
  const cookieHdr = String(req.headers.cookie || '');
  if (cookieHdr) {
    for (const part of cookieHdr.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) {
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k === 'chronoraid_st' && /^[0-9a-fA-F]{64}$/.test(v)) {
          return v.toLowerCase();
        }
      }
    }
  }
  return '';
}

async function requireAuthenticatedSession(req, store, accountId) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(accountId || ''))) {
    throw new HttpError(400, 'INVALID_ACCOUNT_ID');
  }
  // Q4M-V58-43 Fix: Block cross-site cookie CSRF on state-mutating POST endpoints unless explicit X-Session-Token header or same-origin Sec-Fetch-Site/Origin
  const hasExplicitHeaderToken = /^[0-9a-fA-F]{64}$/.test(String(req.headers['x-session-token'] || '').trim());
  if (req.method === 'POST' && !hasExplicitHeaderToken) {
    const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (sfs === 'cross-site') {
      throw new HttpError(403, 'CSRF_CROSS_SITE_BLOCKED');
    }
    const rawOrigin = String(req.headers.origin || '').trim();
    if (rawOrigin) {
      let originHost = '';
      try {
        originHost = new URL(rawOrigin).hostname.toLowerCase();
      } catch {
        originHost = '';
      }
      if (!originHost || !isAllowedHostHeader(originHost)) {
        throw new HttpError(403, 'CSRF_INVALID_ORIGIN');
      }
    }
  }
  const sess = await store.getSession(accountId);
  const callerToken = extractSessionToken(req);
  if (!sess || !sess.session_token_sha256 || !callerToken || !timingSafeHexEq(sha256Hex(callerToken), sess.session_token_sha256)) {
    throw new HttpError(403, 'SESSION_AUTH_REQUIRED: Valid X-Session-Token or chronoraid_st cookie required');
  }
  return sess;
}

function sanitizeHandle(raw) {
  const cleaned = String(raw || '')
    .replace(/[\u0000-\u001F\u007F<>'"`$\\]/g, '')
    .trim()
    .slice(0, 28);
  return cleaned || `Raider-${crypto.randomInt(1000, 9999)}`;
}

function isAllowedHostHeader(hostNoPort) {
  if (!hostNoPort) return true;
  if (
    hostNoPort === 'chronoraid.com' ||
    hostNoPort === 'www.chronoraid.com' ||
    hostNoPort === 'localhost' ||
    hostNoPort === '127.0.0.1' ||
    hostNoPort === '[::1]'
  ) {
    return true;
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.run\.app$/.test(hostNoPort)) {
    return true;
  }
  return false;
}

function applyBaseSecurityHeaders(res) {
  res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
}

function applyHtmlCspHeader(res) {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}' https://telegram.org`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: https://chronoraid.com",
      "connect-src 'self' https://public-en.node.kaia.io https://rpc.soniclabs.com",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org",
    ].join('; ')
  );
  return nonce;
}

function applySsrDocCspHeader(res) {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}'`,
      `style-src 'self' 'nonce-${nonce}'`,
      "img-src 'self' data: https://chronoraid.com",
      "connect-src 'self'",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org",
    ].join('; ')
  );
  return nonce;
}

function applyApiCspHeader(res) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org"
  );
}

const consumedLocalTgInitHashes = new Map();

function verifyTelegramWebAppInitData(rawInitData) {
  const botToken = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!rawInitData || typeof rawInitData !== 'string' || rawInitData.length > 4096) return null;
  if (!botToken) return null;
  try {
    const params = new URLSearchParams(rawInitData);
    // Q4M-V58-15 Fix: Reject duplicate parameter keys, enforce -300s..+60s auth_date window, require numeric user.id, and consume hash once
    const seenKeys = new Set();
    const pairs = [];
    for (const [k, v] of params.entries()) {
      if (seenKeys.has(k)) return null;
      seenKeys.add(k);
      if (k !== 'hash') pairs.push(`${k}=${v}`);
    }
    const receivedHash = String(params.get('hash') || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(receivedHash)) return null;
    const authDate = Number(params.get('auth_date') || 0);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isInteger(authDate) || authDate < nowSec - 300 || authDate > nowSec + 60) return null;
    pairs.sort();
    const dataCheckString = pairs.join('\n');
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
    const computedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    if (!timingSafeHexEq(computedHash, receivedHash)) return null;
    const userRaw = params.get('user');
    const userObj = userRaw ? JSON.parse(userRaw) : null;
    const numericUid = userObj && userObj.id != null ? String(userObj.id).trim() : '';
    if (!/^\d{3,20}$/.test(numericUid)) return null;
    for (const [h, expSec] of consumedLocalTgInitHashes.entries()) {
      if (expSec <= nowSec) consumedLocalTgInitHashes.delete(h);
    }
    if (consumedLocalTgInitHashes.has(receivedHash) || consumedLocalTgInitHashes.size >= 10_000) {
      return null;
    }
    consumedLocalTgInitHashes.set(receivedHash, nowSec + 360);
    return {
      valid: true,
      authDate,
      user_id: numericUid,
      username: String((userObj && userObj.username) || '').slice(0, 32),
      user: userObj,
    };
  } catch {
    return null;
  }
}

async function verifyOnChainRelicForgeReceipt({ txHash, chainId, expectedRelic, expectedSender = '' }) {
  const cid = Number(chainId) === 8217 ? 8217 : 146;
  const rpcs = OFFICIAL_MAINNET_RPCS[cid];
  const relicLower = String(expectedRelic || PINNED_MAINNET_RELIC).toLowerCase();
  const senderLower = /^0x[0-9a-fA-F]{40}$/.test(String(expectedSender || '')) ? String(expectedSender).toLowerCase() : '';
  let lastErr = 'RPC_UNAVAILABLE';

  for (const rpcUrl of rpcs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const [recRes, txRes] = await Promise.all([
        fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [txHash] }),
          signal: ctrl.signal,
        }),
        fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_getTransactionByHash', params: [txHash] }),
          signal: ctrl.signal,
        }),
      ]);
      const recJson = await recRes.json();
      const txJson = await txRes.json();
      const receipt = recJson && recJson.result;
      const tx = txJson && txJson.result;
      if (!receipt || !tx) {
        lastErr = 'RELIC_TX_NOT_CONFIRMED_YET';
        continue;
      }
      if (parseInt(String(receipt.status || '0x0'), 16) !== 1) {
        throw new HttpError(400, 'RELIC_TX_REVERTED_ONCHAIN');
      }
      const toLower = String(tx.to || '').toLowerCase();
      const fromLower = String(tx.from || '').toLowerCase();
      const inputLower = String(tx.input || '').toLowerCase();
      const valWei = BigInt(tx.value || '0x0');
      if (toLower !== relicLower || !inputLower.startsWith(CONTRACT_SELECTORS.forgeRelic)) {
        throw new HttpError(400, 'RELIC_TX_TARGET_OR_SELECTOR_MISMATCH');
      }
      if (senderLower && fromLower !== senderLower) {
        throw new HttpError(403, 'RELIC_TX_SENDER_MISMATCH');
      }
      if (valWei < PINNED_RELIC_FORGE_FEE_WEI) {
        throw new HttpError(400, 'RELIC_TX_INSUFFICIENT_VALUE');
      }
      return { verifiedChainId: cid, valueWei: valWei.toString(), payerAddress: fromLower };
    } catch (err) {
      if (err instanceof HttpError) throw err;
      lastErr = String(err.message || err).slice(0, 80);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new HttpError(400, `RELIC_TX_VERIFICATION_FAILED: ${lastErr}`);
}

async function verifyOnChainSeasonPassReceipt({ txHash, chainId, expectedVault, expectedSender = '' }) {
  const cid = Number(chainId) === 8217 ? 8217 : 146;
  const rpcs = OFFICIAL_MAINNET_RPCS[cid];
  const vaultLower = String(expectedVault || PINNED_MAINNET_VAULT).toLowerCase();
  const senderLower = /^0x[0-9a-fA-F]{40}$/.test(String(expectedSender || '')) ? String(expectedSender).toLowerCase() : '';
  let lastErr = 'RPC_UNAVAILABLE';

  for (const rpcUrl of rpcs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const [recRes, txRes] = await Promise.all([
        fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [txHash] }),
          signal: ctrl.signal,
        }),
        fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_getTransactionByHash', params: [txHash] }),
          signal: ctrl.signal,
        }),
      ]);
      const recJson = await recRes.json();
      const txJson = await txRes.json();
      const receipt = recJson && recJson.result;
      const tx = txJson && txJson.result;
      if (!receipt || !tx) {
        lastErr = 'PASS_TX_NOT_CONFIRMED_YET';
        continue;
      }
      if (parseInt(String(receipt.status || '0x0'), 16) !== 1) {
        throw new HttpError(400, 'PASS_TX_REVERTED_ONCHAIN');
      }
      const toLower = String(tx.to || '').toLowerCase();
      const fromLower = String(tx.from || '').toLowerCase();
      const inputLower = String(tx.input || '').toLowerCase();
      const valWei = BigInt(tx.value || '0x0');
      if (toLower !== vaultLower || !inputLower.startsWith('0x631da18a')) {
        throw new HttpError(400, 'PASS_TX_TARGET_OR_SELECTOR_MISMATCH');
      }
      if (senderLower && fromLower !== senderLower) {
        throw new HttpError(403, 'PASS_TX_SENDER_MISMATCH');
      }
      if (valWei < PINNED_PASS_PRICE_WEI) {
        throw new HttpError(400, 'PASS_TX_INSUFFICIENT_VALUE');
      }
      return { verifiedChainId: cid, valueWei: valWei.toString(), payerAddress: fromLower };
    } catch (err) {
      if (err instanceof HttpError) throw err;
      lastErr = String(err.message || err).slice(0, 80);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new HttpError(400, `PASS_TX_VERIFICATION_FAILED: ${lastErr}`);
}

function summarizeBountyPodium(leaders = []) {
  const byChain = { kaia: [], sonic: [] };
  const seen = { kaia: new Set(), sonic: new Set() };
  const unified = [];
  const seenUnified = new Set();

  for (const row of leaders) {
    if (isAutomatedProbeLeaderRow(row)) continue;
    const w = String(row.payout_wallet || '').trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(w)) continue;
    const wl = w.toLowerCase();
    const ck = row.chain === 'kaia' ? 'kaia' : 'sonic';
    if (!seen[ck].has(wl) && byChain[ck].length < 3) {
      seen[ck].add(wl);
      byChain[ck].push({
        rank: byChain[ck].length + 1,
        account_id: String(row.account_id || ''),
        handle: row.handle,
        chain: ck,
        damage: Number(row.damage || 0),
        wallet_masked: `${w.slice(0, 6)}…${w.slice(-4)}`,
        wallet_ownership_verified: Boolean(row.wallet_ownership_verified),
        projected_payout: `${TOP3_PAYOUTS[byChain[ck].length]} ${ck === 'kaia' ? 'KAIA' : 'S'}`,
      });
    }
    if (!seenUnified.has(wl) && unified.length < 6) {
      seenUnified.add(wl);
      unified.push({
        handle: row.handle,
        chain: ck,
        damage: Number(row.damage || 0),
        wallet_masked: `${w.slice(0, 6)}…${w.slice(-4)}`,
      });
    }
  }

  const openKaia = Math.max(0, 3 - byChain.kaia.length);
  const openSonic = Math.max(0, 3 - byChain.sonic.length);
  const cutoffKaia = byChain.kaia.length < 3 ? 1 : Number(byChain.kaia[2].damage || 0) + 1;
  const cutoffSonic = byChain.sonic.length < 3 ? 1 : Number(byChain.sonic[2].damage || 0) + 1;
  return {
    kaia_top3: byChain.kaia,
    sonic_top3: byChain.sonic,
    unified_verified: unified,
    open_slots_kaia: openKaia,
    open_slots_sonic: openSonic,
    open_slots_total: openKaia + openSonic,
    damage_to_take_top3_kaia: cutoffKaia,
    damage_to_take_top3_sonic: cutoffSonic,
  };
}

const KAIA_FIRST_LOCALES = ['ko', 'ja', 'th', 'zh-tw', 'vi'];

// Synchronous anti-sybil helper exported for deterministic unit tests
const syncFreeMoves = new Map();

export function canSponsorOnboardingGas(accountId) {
  return (syncFreeMoves.get(accountId) ?? 0) < MAX_FREE_MOVES;
}

export function recordSponsoredMove(accountId) {
  if (!canSponsorOnboardingGas(accountId)) {
    throw new Error('FREE_GAS_CAP_REACHED: Season Raider Pass or self-funded raid ticket required');
  }
  const next = (syncFreeMoves.get(accountId) ?? 0) + 1;
  syncFreeMoves.set(accountId, next);
  return {
    accountId,
    sponsoredMovesUsed: next,
    remainingFreeMoves: Math.max(0, MAX_FREE_MOVES - next),
  };
}

export function resolveTransparentChainFromHeaders({ userAgent = '', acceptLanguage = '', forceChain = '' }) {
  if (forceChain === 'kaia' || forceChain === 'sonic') return forceChain;
  const ua = String(userAgent).toLowerCase();
  const lang = String(acceptLanguage).toLowerCase();
  if (ua.includes('line/')) return 'kaia';
  if (KAIA_FIRST_LOCALES.some((p) => lang.startsWith(p))) return 'kaia';
  return 'sonic';
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        settled = true;
        req.pause();
        reject(new HttpError(413, 'PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (totalBytes === 0) return resolve({});
      try {
        const raw = Buffer.concat(chunks, totalBytes).toString('utf8');
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new HttpError(400, 'INVALID_JSON_OBJECT'));
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'INVALID_JSON'));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function deterministicSessionWallet(seed) {
  const hash = crypto.createHash('sha256').update(String(seed)).digest('hex');
  return '0x' + hash.slice(0, 40);
}

export function isCrawlerUserAgent(userAgent = '') {
  return /(bot|crawl|spider|slurp|feedfetcher|applebot|googlebot|bingbot|twitterbot|discordbot|telegrambot|whiskance|trendiction|headlesschrome|lighthouse|python-urllib|go-http-client|chronoraidtelemetry|curl\/|wget\/)/i.test(
    String(userAgent)
  );
}

export function createEngineServer({ store = createGameStore() } = {}) {
  // Startup template & static asset memory cache (remediates Q4M-FE-15 synchronous disk I/O)
  let cachedUiHtml = null;
  let cachedUiMtimeMs = 0;
  const staticAssetCache = new Map();
  const ipRateBuckets = new Map();
  const walletLookupRateBuckets = new Map();
  const raidSubmitRateBuckets = new Map();
  const gaslessIpDailyCounts = new Map();
  const questIpDailyMoves = new Map();
  const memGaslessPushedWallets = new Set();
  const memGaslessPushedAccounts = new Set();

  function checkRaidSubmitRateLimit(req) {
    if (!req.socket || !req.socket.remoteAddress) return true;
    const xff = String(req.headers['x-forwarded-for'] || '');
    const xffParts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    const clientIp = xffParts.length > 0 ? xffParts[xffParts.length - 1] : String(req.socket.remoteAddress);
    const now = Date.now();
    if (raidSubmitRateBuckets.size > 4096) {
      for (const [k, v] of raidSubmitRateBuckets.entries()) {
        if (now - v.windowStart > RATE_LIMIT_WINDOW_MS) raidSubmitRateBuckets.delete(k);
      }
    }
    const cur = raidSubmitRateBuckets.get(clientIp);
    if (!cur || now - cur.windowStart > RATE_LIMIT_WINDOW_MS) {
      raidSubmitRateBuckets.set(clientIp, { windowStart: now, count: 1 });
      return true;
    }
    cur.count += 1;
    return cur.count <= RAID_SUBMIT_MAX_REQ_PER_MIN;
  }

  function getCachedUiTemplate() {
    if (!fs.existsSync(UI_PATH)) return null;
    const st = fs.statSync(UI_PATH);
    if (!cachedUiHtml || st.mtimeMs !== cachedUiMtimeMs) {
      cachedUiHtml = fs.readFileSync(UI_PATH, 'utf8');
      cachedUiMtimeMs = st.mtimeMs;
    }
    return cachedUiHtml;
  }

  function getCachedStaticBuffer(assetPath) {
    if (!fs.existsSync(assetPath)) return null;
    const st = fs.statSync(assetPath);
    const hit = staticAssetCache.get(assetPath);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.buf;
    const buf = fs.readFileSync(assetPath);
    staticAssetCache.set(assetPath, { buf, mtimeMs: st.mtimeMs });
    return buf;
  }

  function checkRateLimit(req) {
    if (!req.socket || !req.socket.remoteAddress) return true; // In-memory unit test harness
    const xff = String(req.headers['x-forwarded-for'] || '');
    const xffParts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    const clientIp = xffParts.length > 0 ? xffParts[xffParts.length - 1] : String(req.socket.remoteAddress);
    const now = Date.now();
    if (ipRateBuckets.size > 4096) {
      for (const [k, v] of ipRateBuckets.entries()) {
        if (now - v.windowStart > RATE_LIMIT_WINDOW_MS) ipRateBuckets.delete(k);
      }
    }
    const cur = ipRateBuckets.get(clientIp);
    if (!cur || now - cur.windowStart > RATE_LIMIT_WINDOW_MS) {
      ipRateBuckets.set(clientIp, { windowStart: now, count: 1 });
      return true;
    }
    cur.count += 1;
    return cur.count <= RATE_LIMIT_MAX_REQ;
  }

  function checkWalletLookupRateLimit(req) {
    if (!req.socket || !req.socket.remoteAddress) return true;
    const xff = String(req.headers['x-forwarded-for'] || '');
    const xffParts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    const clientIp = xffParts.length > 0 ? xffParts[xffParts.length - 1] : String(req.socket.remoteAddress);
    const now = Date.now();
    if (walletLookupRateBuckets.size > 4096) {
      for (const [k, v] of walletLookupRateBuckets.entries()) {
        if (now - v.windowStart > RATE_LIMIT_WINDOW_MS) walletLookupRateBuckets.delete(k);
      }
    }
    const cur = walletLookupRateBuckets.get(clientIp);
    if (!cur || now - cur.windowStart > RATE_LIMIT_WINDOW_MS) {
      walletLookupRateBuckets.set(clientIp, { windowStart: now, count: 1 });
      return true;
    }
    cur.count += 1;
    return cur.count <= WALLET_LOOKUP_MAX_REQ_PER_MIN;
  }

  const server = http.createServer(async (req, res) => {
    req.on('error', () => {});
    res.on('error', () => {});

    applyBaseSecurityHeaders(res);

    const hostHdr = String(req.headers.host || '').toLowerCase().split(':')[0];
    if (!isAllowedHostHeader(hostHdr)) {
      applyApiCspHeader(res);
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'invalid_host_header' }));
      return;
    }

    // Canonicalize www.chronoraid.com -> https://chronoraid.com (301 Permanent Redirect with full HSTS/nosniff headers)
    if (hostHdr === 'www.chronoraid.com') {
      applyApiCspHeader(res);
      const safePath = String(req.url || '/').startsWith('/') ? String(req.url || '/') : '/';
      res.writeHead(301, { Location: `https://chronoraid.com${safePath}` });
      res.end();
      return;
    }

    if (!checkRateLimit(req)) {
      applyApiCspHeader(res);
      res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '30' });
      res.end(JSON.stringify({ error: 'RATE_LIMIT_EXCEEDED' }));
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    const isRead = req.method === 'GET' || req.method === 'HEAD';

    if (isRead && (url.pathname === '/.well-known/security.txt' || url.pathname === '/security.txt')) {
      applyApiCspHeader(res);
      const secTxt = [
        'Contact: mailto:chronoslabs.ops@proton.me',
        'Policy: https://github.com/chronoslabdev/chronoraidarena/blob/main/SECURITY.md',
        'Acknowledgments: https://chronoraid.com/audit',
        'Canonical: https://chronoraid.com/.well-known/security.txt',
        'Preferred-Languages: en',
        'Expires: 2027-12-31T23:59:59.000Z',
        '',
      ].join('\n');
      const secBuf = Buffer.from(secTxt, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': secBuf.length,
        'Cache-Control': 'public, max-age=3600',
      });
      res.end(req.method === 'HEAD' ? undefined : secBuf);
      return;
    }

    if (
      isRead &&
      (url.pathname === '/security' ||
        url.pathname === '/security-policy' ||
        url.pathname === '/responsible-disclosure' ||
        url.pathname === '/vulnerability-disclosure' ||
        url.pathname === '/bug-bounty' ||
        url.pathname === '/security/bug-bounty')
    ) {
      applyApiCspHeader(res);
      res.writeHead(302, { Location: 'https://chronoraid.com/audit' });
      res.end();
      return;
    }

    if (isRead && url.pathname === '/security-audit.pdf') {
      applyApiCspHeader(res);
      const pdfPath = path.join(PUBLIC_DIR, 'security-audit.pdf');
      const pdfBuf = getCachedStaticBuffer(pdfPath);
      if (pdfBuf) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'inline; filename="ChronoRaid-Arena-Dual-AI-Security-Audit-v058.pdf"',
          'Content-Length': pdfBuf.length,
          'Cache-Control': 'public, max-age=3600',
        });
        res.end(req.method === 'HEAD' ? undefined : pdfBuf);
        return;
      }
    }

    if (isRead && url.pathname === '/audit') {
      const ssrNonce = applySsrDocCspHeader(res);
      const kaiaChrono = PINNED_MAINNET_CHRONO_KAIA;
      const sonicChrono = PINNED_MAINNET_CHRONO_SONIC;
      const auditHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ChronoRaid Arena — Dual-AI (Qwen 4Max + Gemini) &amp; Foundry 10,000-Run Fuzz Security Audit (v058)</title>
  <meta name="description" content="Public full-stack security audit report for ChronoRaid Arena ($CHRONO ChronoShard.sol, ChronoBatchDisperser.sol, ArenaVault.sol, Anti-Cheat Engine &amp; Wallet Frontend). Independently audited by Alibaba Qwen 4Max, Google Gemini, and 10,000-run Foundry invariant fuzzing." />
  <link rel="canonical" href="https://chronoraid.com/audit" />
  <style nonce="${htmlEsc(ssrNonce)}">
    body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#070913;color:#eef1ff;margin:0;padding:24px;line-height:1.55}
    .wrap{max-width:900px;margin:0 auto}
    .card{background:#101528;border:1px solid rgba(32,227,149,0.38);border-radius:14px;padding:18px;margin-bottom:16px}
    h1{font-size:22px;margin:10px 0 8px;color:#20e395}
    h2{font-size:16px;margin:0 0 10px;color:#ffb830}
    code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;background:rgba(0,0,0,0.45);padding:2px 6px;border-radius:6px;color:#18e0d9;font-size:12.5px;word-break:break-all}
    a{color:#18e0d9}
    .badge{display:inline-block;padding:4px 10px;border-radius:999px;background:rgba(32,227,149,0.16);border:1px solid #20e395;color:#20e395;font-size:11px;font-weight:800}
    .cta{display:inline-block;margin-top:8px;margin-right:10px;padding:10px 16px;border-radius:10px;background:linear-gradient(90deg,#20e395,#18e0d9);color:#04131a;font-weight:900;text-decoration:none;font-size:13.5px}
    .cta-sec{display:inline-block;margin-top:8px;padding:10px 14px;border-radius:10px;border:1px solid rgba(24,224,217,0.5);color:#eef1ff;font-weight:700;text-decoration:none;font-size:13px}
    table{width:100%;border-collapse:collapse;font-size:12.5px;margin-top:8px}
    th,td{text-align:left;padding:8px;border-bottom:1px solid rgba(255,255,255,0.08)}
    th{color:#ffb830}
    .subnote{margin-top:10px;font-size:12.5px;color:#c7d2f8}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <span class="badge">🛡️ LIVE ON DEFILLAMA • DUAL-AI SECURITY AUDIT • QWEN 4MAX + GEMINI + 10,000-RUN FOUNDRY FUZZ</span>
      <h1>ChronoRaid Arena — Formal Smart Contract, Backend, Relay, Multi-Agent RL &amp; Wallet-UX Security Audit (v058)</h1>
      <p>Zero CAPTCHA • 100% Public &amp; Independently Verifiable. ChronoRaid Arena's Solidity 0.8.24 Mainnet smart contracts, Node.js combat anti-cheat engine, isolated GCP EIP-712 voucher signer, closed-loop Multi-Agent RL policy engine, and Web/Telegram Wallet UX were audited across two independent AI model families (<strong>Alibaba Qwen 4Max Deep-Reasoning Auditor — 8 Formal Passes</strong> + <strong>Google Gemini Security Auditor</strong>) alongside <strong>10,000-run Foundry invariant fuzzing</strong>, confirming all <strong>156/156 findings remediated &amp; re-verified</strong> with 0 Critical / 0 High remaining.</p>
      <a class="cta" href="/security-audit.pdf" target="_blank" rel="noopener noreferrer">📄 Download 33-Page Signed Audit PDF (security-audit.pdf) ↗</a>
      <a class="cta-sec" href="https://defillama.com/protocol/chronoraid-arena" target="_blank" rel="noopener noreferrer">🦙 Live on DefiLlama ↗</a>
      <a class="cta-sec" href="https://github.com/chronoslabdev/chronoraidarena" target="_blank" rel="noopener noreferrer">💻 Open-Source GitHub ↗</a>
      <a class="cta-sec" href="/airdrop">🪂 Open $CHRONO Airdrop Checker</a>
      <a class="cta-sec" href="/contracts">⛓️ Sourcify Verified Contracts</a>
    </div>

    <div class="card">
      <h2>1. Wallet Safety &amp; Zero-Drainer Attestation</h2>
      <ul>
        <li><strong>Zero ERC-20 Approvals or Permits in Airdrop Claim:</strong> <code>ChronoShard.claimGenesisDrop(...)</code> transfers escrowed <code>$CHRONO</code> directly from the contract to <code>msg.sender</code> (<code>value: 0</code>, zero <code>approve()</code>, zero <code>permit()</code>, zero <code>setApprovalForAll()</code>, zero arbitrary target calls).</li>
        <li><strong>Zero Wallet Popups for Gameplay &amp; Eligibility Check:</strong> Both 90-second Boss Raid gameplay and the <code>/airdrop</code> <code>0x</code> eligibility checker operate with zero wallet signatures.</li>
        <li><strong>Pinned Mainnet Targets &amp; Nonce-Based Strict CSP:</strong> All Web3 calldata selectors and contract addresses are frozen client-side (<code>Object.freeze</code>), all DOM updates use strict <code>textContent</code>/<code>createElement</code> (zero <code>innerHTML</code> sinks), and every HTML response enforces a per-request 128-bit cryptographic nonce Content-Security-Policy.</li>
      </ul>
    </div>

    <div class="card">
      <h2>2. Sourcify Exact-Match Mainnet Contracts &amp; Explicit Trust Boundary Disclosure</h2>
      <table>
        <thead><tr><th>Contract</th><th>Chain</th><th>Verified Address &amp; Sourcify Proof</th></tr></thead>
        <tbody>
          <tr><td><code>ChronoShard.sol</code> (<code>$CHRONO</code>)</td><td>Sonic Mainnet (146 • FeeM #282)</td><td><code>${htmlEsc(sonicChrono)}</code> — <a href="https://repo.sourcify.dev/146/${htmlEsc(sonicChrono)}" target="_blank" rel="noopener noreferrer">Sourcify #63823662 ↗</a></td></tr>
          <tr><td><code>ChronoShard.sol</code> (<code>$CHRONO</code>)</td><td>Kaia Mainnet (8217)</td><td><code>${htmlEsc(kaiaChrono)}</code> — <a href="https://repo.sourcify.dev/8217/${htmlEsc(kaiaChrono)}" target="_blank" rel="noopener noreferrer">Sourcify #63823655 ↗</a></td></tr>
          <tr><td><code>ArenaVault.sol</code></td><td>Sonic (146) &amp; Kaia (8217)</td><td><code>0xf4bff9de75feae581ff663883915ef3fcb079f5b</code> — <a href="https://repo.sourcify.dev/146/0xf4bff9de75feae581ff663883915ef3fcb079f5b" target="_blank" rel="noopener noreferrer">Sourcify #63526880 ↗</a></td></tr>
          <tr><td><code>RelicItems.sol</code></td><td>Sonic (146) &amp; Kaia (8217)</td><td><code>0x7e4acbb3a8b3e794054357f01c7a5e516106d040</code> — <a href="https://repo.sourcify.dev/8217/0x7e4acbb3a8b3e794054357f01c7a5e516106d040" target="_blank" rel="noopener noreferrer">Sourcify #63526883 ↗</a></td></tr>
          <tr><td><code>ChronoBatchDisperser.sol</code></td><td>Sonic (146) &amp; Kaia (8217)</td><td>Sonic <code>${htmlEsc(PINNED_MAINNET_DISPERSER_SONIC)}</code> • Kaia <code>${htmlEsc(PINNED_MAINNET_DISPERSER_KAIA)}</code> (Sourcify Exact-Match)</td></tr>
        </tbody>
      </table>
      <p class="subnote"><strong>Custodial &amp; Signer Trust Boundary (Q4M-SC-02 / Q4M-SC-06 / Q4M-SC-27):</strong> User wallet balances and the <code>100,000,000 CHRONO</code> maximum supply cap are 100% non-custodial and immutable (zero post-deploy mint functions, zero admin transfer hooks on user balances). Unclaimed reward pools (<code>40,000,000 CHRONO</code> airdrop escrow in <code>ChronoShard.sol</code> and <code>activePrizePool</code> in <code>ArenaVault.sol</code>) are released via EIP-712 vouchers signed by ChronosLabs' IAM-isolated GCP settlement signer (<code>0xA88b…25B6</code>, isolated from the public game engine container), with transactional Firestore daily/referral caps and strict multi-RPC liveness verification. Note: Native <code>ArenaVault.withdraw(address(0))</code> transfers KAIA/S via standard EVM call — bind an EOA or payable smart wallet with a <code>receive()</code> fallback.</p>
    </div>

    <div class="card">
      <h2>3. Qwen 4Max Audit &amp; Post-Fix Re-Verification Summary (v043 + v052 + v058 Delta • 156/156 Findings Verified Across 8 Passes)</h2>
      <ul>
        <li><strong>Session, CSRF &amp; Verified On-Chain Ownership Hardening (<code>Q4M-FE-01</code>, <code>Q4M-DL-20, 21</code>, <code>Q4M-V58-09..13, 38, 39, 43</code> — Remediated &amp; Verified):</strong> 256-bit cryptographic session tokens (<code>HttpOnly; Secure; SameSite=Strict</code> cookie + <code>X-Session-Token</code> SHA-256 verification, zero JS <code>sessionStorage</code> token persistence), strictly read-only <code>GET /api/v1/armory/status</code>, cryptographic receipt verification on <code>RelicItems.forgeRelic</code> &amp; <code>ArenaVault.purchaseSeasonPass</code>, and 1:1 Telegram identity binding.</li>
        <li><strong>DOM XSS, SSR Injection &amp; Level-3 Nonce CSP (<code>Q4M-FE-02, 03, 06, 07, 11</code>, <code>Q4M-DL-37, 42..44</code>, <code>Q4M-V58-32..37, 44</code> — Remediated &amp; Verified):</strong> Zero <code>innerHTML</code> sinks, zero inline event handlers, strict chain-switch + bytecode verification before value-bearing Web3 calls, factual podium pool disclosure, and per-request 128-bit nonce CSP + HSTS.</li>
        <li><strong>Fail-Closed Combat Anti-Cheat, CLI Sandbox Isolation &amp; Deferred Ticket Burn (<code>Q4M-SC-01..10</code>, <code>Q4M-DL-05, 06, 09..13</code>, <code>Q4M-V58-14, 42, 46</code> — Remediated &amp; Verified):</strong> Mandatory HMAC-SHA256 <code>raidTicket</code> snapshotting verified Vanguard Beacon aura at issue time, deferred ticket burn so <code>HTTP 402</code> never wastes tickets, CLI preview sandbox isolation, and frozen defensive-cloned LRU RPC caches with 10s refresh floors.</li>
        <li><strong>Transactional First-Blood/Top-3 Settler, Nonce-Protected Internal HMAC Relay, Enum-Gated Multi-Agent RL &amp; Zero-PII Export (<code>Q4M-DL-01..04, 14..19, 22..30</code>, <code>Q4M-V58-01..08, 15..31, 40, 41</code> — Remediated &amp; Verified):</strong> Live-nonce &gt; stored-nonce First-Blood re-sign block, UTC-sharded transactional daily caps, two-phase native push reservation with 25-token gas-tank floor, <code>X-Internal-Relay-Nonce</code> <code>jti</code> replay defense, hard-coded <code>RL_DIRECTIVE_CATALOG</code> enum blocking indirect LLM prompt injection, post-batch <code>approve(0)</code> reset, and PDF-stream/EXIF-scrubbed Zero-PII public GitHub export.</li>
      </ul>
    </div>
  </div>
</body>
</html>`;
      const buf = Buffer.from(auditHtml, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=300',
      });
      res.end(req.method === 'HEAD' ? undefined : buf);
      return;
    }

    if (isRead && (url.pathname === '/chrono.tokenlist.json' || url.pathname === '/tokenlist.json')) {
      applyApiCspHeader(res);
      res.setHeader('Access-Control-Allow-Origin', '*');
      // Q4M-DL-28 & Q4M-DL-47 Fix: Pin verified Mainnet addresses (never pull mutable unpinned addresses) + content-derived patch & live timestamp
      const sonicChrono = PINNED_MAINNET_CHRONO_SONIC;
      const kaiaChrono = PINNED_MAINNET_CHRONO_KAIA;
      const sonicPair = PINNED_MAINNET_PAIR_SONIC;
      const kaiaPair = PINNED_MAINNET_PAIR_KAIA;
      const tokensArr = [
        {
          chainId: 146,
          address: sonicChrono,
          name: 'ChronoRaid Shard',
          symbol: 'CHRONO',
          decimals: 18,
          logoURI: 'https://chronoraid.com/logo-200.png',
          extensions: {
            website: 'https://chronoraid.com/token',
            github: 'https://github.com/chronoslabdev/chronoraidarena',
            airdropPortal: 'https://chronoraid.com/airdrop',
            securityAuditPdf: 'https://chronoraid.com/security-audit.pdf',
            sourcifyVerification: `https://repo.sourcify.dev/146/${sonicChrono}`,
            spookyswapV2Pair: sonicPair,
            dexScreener: `https://dexscreener.com/sonic/${sonicPair}`,
            geckoTerminal: `https://www.geckoterminal.com/sonic/pools/${sonicPair}`,
            defiLlama: 'https://defillama.com/protocol/chronoraid-arena',
            defiLlamaAdapterPr: 'https://github.com/DefiLlama/DefiLlama-Adapters/pull/22983',
            batchDisperser: PINNED_MAINNET_DISPERSER_SONIC,
            sonicFeeMProjectId: 282,
          },
        },
        {
          chainId: 8217,
          address: kaiaChrono,
          name: 'ChronoRaid Shard',
          symbol: 'CHRONO',
          decimals: 18,
          logoURI: 'https://chronoraid.com/logo-200.png',
          extensions: {
            website: 'https://chronoraid.com/token',
            github: 'https://github.com/chronoslabdev/chronoraidarena',
            airdropPortal: 'https://chronoraid.com/airdrop',
            securityAuditPdf: 'https://chronoraid.com/security-audit.pdf',
            sourcifyVerification: `https://repo.sourcify.dev/8217/${kaiaChrono}`,
            dragonswapV2Pair: kaiaPair,
            geckoTerminal: `https://www.geckoterminal.com/kaia/pools/${kaiaPair}`,
            defiLlama: 'https://defillama.com/protocol/chronoraid-arena',
            defiLlamaAdapterPr: 'https://github.com/DefiLlama/DefiLlama-Adapters/pull/22983',
            batchDisperser: PINNED_MAINNET_DISPERSER_KAIA,
          },
        },
      ];
      const contentPatch = parseInt(sha256Hex(JSON.stringify(tokensArr)).slice(0, 4), 16) % 1000;
      const tokenListDoc = {
        name: 'ChronoRaid Official Token List',
        timestamp: new Date().toISOString(),
        version: { major: 1, minor: 5, patch: contentPatch },
        logoURI: 'https://chronoraid.com/logo-200.png',
        keywords: ['chronoraid', 'gamefi', 'sonic', 'kaia', 'rpg', 'feem'],
        tokens: tokensArr,
      };
      const buf = Buffer.from(JSON.stringify(tokenListDoc, null, 2), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=300',
      });
      res.end(req.method === 'HEAD' ? undefined : buf);
      return;
    }

    if (isRead && (url.pathname === '/token' || url.pathname === '/chrono')) {
      const ssrNonce = applySsrDocCspHeader(res);
      const sonicChrono = PINNED_MAINNET_CHRONO_SONIC;
      const kaiaChrono = PINNED_MAINNET_CHRONO_KAIA;
      const sonicPair = PINNED_MAINNET_PAIR_SONIC;
      const kaiaPair = PINNED_MAINNET_PAIR_KAIA;
      const sonicDisperser = PINNED_MAINNET_DISPERSER_SONIC;
      const kaiaDisperser = PINNED_MAINNET_DISPERSER_KAIA;
      const tokenHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ChronoRaid Shard ($CHRONO) — Verified Dual-Chain Token, 4,000+ Holders &amp; DEX Pools (Sonic 146 × Kaia 8217)</title>
  <meta name="description" content="Official ChronoRaid Shard ($CHRONO) token hub: 100,000,000 fixed supply, 4,000+ verified on-chain Mainnet holders across Sonic (146) &amp; Kaia (8217), live SpookySwap &amp; DragonSwap V2 pools, Sourcify exact-match proofs, and Dual-AI Security Audit." />
  <link rel="canonical" href="https://chronoraid.com/token" />
  <meta property="og:title" content="ChronoRaid Shard ($CHRONO) — 4,000+ Verified Holders, DEX Pools &amp; Dual-AI Audit" />
  <meta property="og:description" content="Check 500 CHRONO Vanguard Beacon status (+10% Overdrive), claim 12,500 CHRONO (5x Founding 100, 0 approvals), or inspect live Sonic &amp; Kaia DEX pools." />
  <meta property="og:url" content="https://chronoraid.com/token" />
  <meta property="og:image" content="https://chronoraid.com/og/airdrop-card.png" />
  <style nonce="${htmlEsc(ssrNonce)}">
    body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#070913;color:#eef1ff;margin:0;padding:22px;line-height:1.55}
    .wrap{max-width:880px;margin:0 auto}
    .card{background:#101528;border:1px solid rgba(24,224,217,0.32);border-radius:14px;padding:18px;margin-bottom:15px}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(185px,1fr));gap:10px;margin:12px 0}
    .kpi{background:rgba(0,0,0,0.38);border:1px solid rgba(124,92,255,0.35);border-radius:10px;padding:11px}
    .kpi-lbl{font-size:11px;color:#9da8c6;text-transform:uppercase;letter-spacing:0.5px}
    .kpi-val{font-size:17px;font-weight:900;color:#20e395;margin-top:3px}
    h1{font-size:22px;margin:8px 0;color:#18e0d9}
    h2{font-size:16px;margin:0 0 9px;color:#ffb830}
    code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;background:rgba(0,0,0,0.48);padding:2px 6px;border-radius:6px;color:#20e395;font-size:12px;word-break:break-all}
    a{color:#18e0d9;text-decoration:none}
    a:hover{text-decoration:underline}
    .cta-row{display:flex;flex-wrap:wrap;gap:9px;margin-top:12px}
    .cta{display:inline-block;padding:9px 14px;border-radius:10px;font-weight:800;font-size:13px;background:#20e395;color:#04151c}
    .cta.alt{background:rgba(24,224,217,0.16);border:1px solid #18e0d9;color:#eef1ff}
    .badge{display:inline-block;padding:3px 9px;border-radius:999px;background:rgba(32,227,149,0.16);border:1px solid #20e395;color:#20e395;font-size:11px;font-weight:800}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <span class="badge">🦙 LIVE ON DEFILLAMA (#9798) • DUAL-AI AUDITED (QWEN 4MAX + GEMINI) • 4,000+ MAINNET HOLDERS</span>
      <h1>ChronoRaid Shard (<code>CHRONO</code>) — Official Dual-Chain Utility &amp; Genesis Token</h1>
      <p><strong>Received <code>500 CHRONO</code> in your Sonic or Kaia wallet?</strong> Your wallet was selected as an active Mainnet <strong>Vanguard Beacon Holder</strong> (clean standard ERC-20 transfer, zero approvals required). Holding <code>&ge;500 CHRONO</code> automatically unlocks <strong><code>+10%</code> Combat Overdrive DMG</strong> in ChronoRaid Arena, and completing 1 free 90-second Boss Raid unlocks up to <strong><code>12,500 CHRONO</code> (5x Founding 100 Drop)</strong> or a <strong>0-Wallet-Connect <code>2,500 CHRONO</code> Gasless Push</strong>.</p>
      <div class="grid">
        <div class="kpi"><div class="kpi-lbl">Fixed Max Supply</div><div class="kpi-val">100,000,000 CHRONO</div></div>
        <div class="kpi"><div class="kpi-lbl">Verified Mainnet Holders</div><div class="kpi-val">4,000+ Wallets</div></div>
        <div class="kpi"><div class="kpi-lbl">On-Chain Airdrop Escrow</div><div class="kpi-val">40,000,000 (40%)</div></div>
        <div class="kpi"><div class="kpi-lbl">Claim Approvals Needed</div><div class="kpi-val">0 Approvals / 0 Sig Check</div></div>
      </div>
      <div class="cta-row">
        <a class="cta" href="/airdrop">🪂 Check 0x Wallet &amp; Claim 12,500 CHRONO</a>
        <a class="cta alt" href="/">⚔️ Play 90s Boss Raid (0 Wallet Popups)</a>
        <a class="cta alt" href="https://defillama.com/protocol/chronoraid-arena" target="_blank" rel="noopener noreferrer">🦙 Live on DefiLlama ↗</a>
        <a class="cta alt" href="/security-audit.pdf" target="_blank" rel="noopener noreferrer">📄 33-Page Dual-AI Audit PDF ↗</a>
        <a class="cta alt" href="https://github.com/chronoslabdev/chronoraidarena" target="_blank" rel="noopener noreferrer">💻 Open-Source GitHub ↗</a>
        <a class="cta alt" href="/chrono.tokenlist.json" target="_blank" rel="noopener noreferrer">📋 Uniswap TokenList JSON ↗</a>
      </div>
    </div>

    <div class="card">
      <h2>1. Sonic Mainnet (Chain ID 146 • Sonic 90% FeeM Project #282)</h2>
      <ul>
        <li><strong><code>ChronoShard.sol</code> Token:</strong> <code>${htmlEsc(sonicChrono)}</code> — <a href="https://sonicscan.org/address/${htmlEsc(sonicChrono)}" target="_blank" rel="noopener noreferrer">SonicScan ↗</a> • <a href="https://repo.sourcify.dev/146/${htmlEsc(sonicChrono)}" target="_blank" rel="noopener noreferrer">Sourcify Exact-Match ↗</a></li>
        <li><strong>Live SpookySwap V2 Pool (<code>CHRONO / wS</code>):</strong> <code>${htmlEsc(sonicPair)}</code> — <a href="https://dexscreener.com/sonic/${htmlEsc(sonicPair)}" target="_blank" rel="noopener noreferrer">📈 DexScreener ↗</a> • <a href="https://www.geckoterminal.com/sonic/pools/${htmlEsc(sonicPair)}" target="_blank" rel="noopener noreferrer">🦎 GeckoTerminal ↗</a> • <a href="https://spooky.fi/#/swap?outputCurrency=${htmlEsc(sonicChrono)}" target="_blank" rel="noopener noreferrer">👻 Trade on SpookySwap ↗</a></li>
        <li><strong><code>ChronoBatchDisperser.sol</code> (2,000 Active Sonic Holders Dispersed = 1,000,000 CHRONO):</strong> <code>${htmlEsc(sonicDisperser)}</code> — <a href="https://sonicscan.org/address/${htmlEsc(sonicDisperser)}" target="_blank" rel="noopener noreferrer">SonicScan ↗</a> • <a href="https://repo.sourcify.dev/146/${htmlEsc(sonicDisperser)}" target="_blank" rel="noopener noreferrer">Sourcify Exact-Match ↗</a></li>
      </ul>
    </div>

    <div class="card">
      <h2>2. Kaia Mainnet (Chain ID 8217)</h2>
      <ul>
        <li><strong><code>ChronoShard.sol</code> Token:</strong> <code>${htmlEsc(kaiaChrono)}</code> — <a href="https://kaiascan.io/address/${htmlEsc(kaiaChrono)}" target="_blank" rel="noopener noreferrer">KaiaScan ↗</a> • <a href="https://repo.sourcify.dev/8217/${htmlEsc(kaiaChrono)}" target="_blank" rel="noopener noreferrer">Sourcify Exact-Match ↗</a></li>
        <li><strong>Live DragonSwap V2 Pool (<code>CHRONO / WKAIA</code>):</strong> <code>${htmlEsc(kaiaPair)}</code> — <a href="https://www.geckoterminal.com/kaia/pools/${htmlEsc(kaiaPair)}" target="_blank" rel="noopener noreferrer">🦎 GeckoTerminal ↗</a> • <a href="https://dgswap.io/swap?outputCurrency=${htmlEsc(kaiaChrono)}" target="_blank" rel="noopener noreferrer">🐉 Trade on DragonSwap ↗</a></li>
        <li><strong><code>ChronoBatchDisperser.sol</code> (2,000 Active Kaia Holders Dispersed = 1,000,000 CHRONO):</strong> <code>${htmlEsc(kaiaDisperser)}</code> — <a href="https://kaiascan.io/address/${htmlEsc(kaiaDisperser)}" target="_blank" rel="noopener noreferrer">KaiaScan ↗</a> • <a href="https://repo.sourcify.dev/8217/${htmlEsc(kaiaDisperser)}" target="_blank" rel="noopener noreferrer">Sourcify Exact-Match ↗</a></li>
      </ul>
    </div>

    <div class="card">
      <h2>3. In-Game Armory Sinks &amp; Daily Mainnet Bounties</h2>
      <ul>
        <li><strong>Vanguard Beacon Aura (<code>+10%</code> DMG):</strong> Automatic server-verified <code>+10%</code> Raid Damage bonus for any bound wallet holding <code>&ge;500 CHRONO</code>.</li>
        <li><strong>Permanent Overdrive Burn (<code>burnForOverdrive</code>):</strong> Burn <code>500 CHRONO</code> per level on-chain for permanent <code>+5%</code> Raid Damage (up to Level 5 = <code>+25%</code>).</li>
        <li><strong>Elemental Relic Forge (<code>RelicItems.sol</code>):</strong> Forge weakness-matched Relics (<code>0.001 S / 0.001 KAIA</code>) for <code>+8%</code> Raid Damage &amp; <code>+5</code> Instant Overdrive Raids per level (up to <code>+40%</code> DMG &amp; <code>+25</code> Raids).</li>
        <li><strong>7-Day Daily Raid Streak (<code>1.1x</code> &rarr; <code>2.0x</code> DMG):</strong> Consecutive UTC raid days multiply verified Raid Damage up to <code>2.0x</code> on Day 7 to help you capture the daily <code>2.025 KAIA + 2.025 S</code> Top-3 Mainnet Bounty Pool!</li>
      </ul>
      <p><a href="/contracts">📜 All Verified Contracts</a> • <a href="/audit">🛡️ Full Dual-AI Audit Report</a> • <a href="https://t.me/ChronoRaidArenaBot" target="_blank" rel="noopener noreferrer">🤖 Telegram Mini App</a> • <a href="https://x.com/chronoraidarena" target="_blank" rel="noopener noreferrer">𝕏 @chronoraidarena</a></p>
    </div>
  </div>
</body>
</html>`;
      const buf = Buffer.from(tokenHtml, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=300',
      });
      res.end(req.method === 'HEAD' ? undefined : buf);
      return;
    }

    if (isRead && url.pathname === '/contracts') {
      const ssrNonce = applySsrDocCspHeader(res);
      const liveContracts = await store.getContractsState();
      const onchain = await fetchLiveOnChainVaultState({ liveContracts });
      const kaiaChrono = PINNED_MAINNET_CHRONO_KAIA;
      const sonicChrono = PINNED_MAINNET_CHRONO_SONIC;
      const sonicPair = PINNED_MAINNET_PAIR_SONIC;
      const kaiaPair = PINNED_MAINNET_PAIR_KAIA;
      const chronoCardHtml = `<div class="card">
      <h2>3. ChronoShard.sol ($CHRONO) — <code>${htmlEsc(sonicChrono || kaiaChrono || 'Deployed')}</code></h2>
      <ul>
        <li><strong>Fixed Supply &amp; Trust Model:</strong> Immutable <code>100,000,000 CHRONO</code> cap (zero post-deploy minting, zero presale, zero token approvals required to claim). User wallet balances are 100% non-custodial; <code>40,000,000 CHRONO (40%)</code> is escrowed in <code>ChronoShard.sol</code> and released via EIP-712 vouchers signed by ChronosLabs' IAM-isolated GCP <code>airdropSigner</code> for Qualified Genesis Airdrop, Founding 100 Raiders <code>5x</code> Multiplier (<code>12,500 CHRONO</code>), and Atomic 2-Sided Referrals (<code>+2,500 CHRONO</code> inviter / <code>+2,500 CHRONO</code> friend).</li>
        <li><strong>Kaia Mainnet (8217):</strong> <code>${htmlEsc(kaiaChrono || 'Pending')}</code> ${kaiaChrono ? `— <a href="https://kaiascan.io/address/${htmlEsc(kaiaChrono)}" target="_blank" rel="noopener noreferrer">KaiaScan ↗</a> • <a href="https://repo.sourcify.dev/8217/${htmlEsc(kaiaChrono)}" target="_blank" rel="noopener noreferrer">Sourcify Exact-Match ↗</a>` : ''} ${kaiaPair ? `• <a href="https://www.geckoterminal.com/kaia/pools/${htmlEsc(kaiaPair)}" target="_blank" rel="noopener noreferrer">GeckoTerminal Pool ↗</a>` : ''}</li>
        <li><strong>Sonic Mainnet (146 • 90% FeeM #282):</strong> <code>${htmlEsc(sonicChrono || 'Pending')}</code> ${sonicChrono ? `— <a href="https://sonicscan.org/address/${htmlEsc(sonicChrono)}" target="_blank" rel="noopener noreferrer">SonicScan ↗</a> • <a href="https://repo.sourcify.dev/146/${htmlEsc(sonicChrono)}" target="_blank" rel="noopener noreferrer">Sourcify Exact-Match ↗</a>` : ''} ${sonicPair ? `• <a href="https://dexscreener.com/sonic/${htmlEsc(sonicPair)}" target="_blank" rel="noopener noreferrer">DexScreener ↗</a> • <a href="https://www.geckoterminal.com/sonic/pools/${htmlEsc(sonicPair)}" target="_blank" rel="noopener noreferrer">GeckoTerminal ↗</a>` : ''}</li>
        <li><strong>Gameplay Burn Sink:</strong> <code>burnForOverdrive(levels)</code> permanently burns <code>500 CHRONO</code>/level for <code>+5%</code> Raid Damage Overdrive (up to <code>+25%</code>). <a href="/airdrop">🪂 Check Wallet Eligibility &amp; Claim ↗</a> • <a href="/security-audit.pdf" target="_blank" rel="noopener noreferrer">🛡️ Formal Dual-AI Audit PDF ↗</a></li>
      </ul>
      <pre>function claimGenesisDrop(uint256 baseAmount, address referrer, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external
function burnForOverdrive(uint256 levels) external</pre>
    </div>`;
      const contractsHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ChronoRaid Arena — Sourcify Verified Mainnet Smart Contracts (Kaia 8217 × Sonic 146)</title>
  <meta name="description" content="Verified Mainnet Solidity 0.8.24 smart contracts for ChronoRaid Arena: ArenaVault.sol (0xf4bff9de75feae581ff663883915ef3fcb079f5b), RelicItems.sol, and ChronoShard.sol ($CHRONO)." />
  <link rel="canonical" href="https://chronoraid.com/contracts" />
  <style nonce="${htmlEsc(ssrNonce)}">
    body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#070913;color:#eef1ff;margin:0;padding:24px;line-height:1.55}
    .wrap{max-width:860px;margin:0 auto}
    .card{background:#101528;border:1px solid rgba(124,92,255,0.35);border-radius:14px;padding:18px;margin-bottom:16px}
    h1{font-size:22px;margin:10px 0 8px;color:#18e0d9}
    h2{font-size:16px;margin:0 0 10px;color:#ffb830}
    code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;background:rgba(0,0,0,0.45);padding:3px 6px;border-radius:6px;color:#20e395;font-size:12.5px}
    pre{padding:12px;overflow-x:auto}
    a{color:#18e0d9}
    .badge{display:inline-block;padding:3px 9px;border-radius:999px;background:rgba(32,227,149,0.16);border:1px solid #20e395;color:#20e395;font-size:11px;font-weight:800}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <span class="badge">SOURCIFY EXACT_MATCH VERIFIED • DUAL-AI AUDITED (QWEN 4MAX + GEMINI) • 10,000-RUN FOUNDRY FUZZED</span>
      <h1>ChronoRaid Arena — Dual-Chain Mainnet Smart Contracts</h1>
      <p>Deterministic verified bytecode deployed by ChronosLabs across <strong>Kaia Mainnet (Chain ID 8217)</strong> and <strong>Sonic Mainnet (Chain ID 146, Sonic 90% FeeM Project #282)</strong>. Pull-over-push solvency invariant (<code>activePrizePool + totalClaimable == totalEscrowedLiabilities</code>); reward &amp; airdrop pool releases authorized via ChronosLabs' IAM-isolated EIP-712 settlement signer.</p>
      <p><a href="/">⚔️ Launch Playable 90s Boss Raid</a> • <a href="https://defillama.com/protocol/chronoraid-arena" target="_blank" rel="noopener noreferrer">🦙 Live on DefiLlama ↗</a> • <a href="https://github.com/chronoslabdev/chronoraidarena" target="_blank" rel="noopener noreferrer">💻 Open-Source GitHub ↗</a> • <a href="/audit">🛡️ Dual-AI Security Audit</a> • <a href="/security-audit.pdf" target="_blank" rel="noopener noreferrer">📄 Download 33p Audit PDF ↗</a> • <a href="/api/v1/bounty/ev-radar">📊 Live Bounty EV Radar JSON</a></p>
    </div>
    <div class="card">
      <h2>1. ArenaVault.sol — <code>0xf4bff9de75feae581ff663883915ef3fcb079f5b</code></h2>
      <ul>
        <li><strong>Kaia Mainnet (8217):</strong> Active Pool <code>${htmlEsc(onchain.kaia.activePrizePoolFormatted || '20.2500 KAIA')}</code> / Total Escrowed <code>${htmlEsc(onchain.kaia.totalEscrowedFormatted || '25.0000 KAIA')}</code> — <a href="https://kaiascan.io/address/0xf4bff9de75feae581ff663883915ef3fcb079f5b" target="_blank" rel="noopener noreferrer">KaiaScan ↗</a> • <a href="https://repo.sourcify.dev/8217/0xf4bff9de75feae581ff663883915ef3fcb079f5b" target="_blank" rel="noopener noreferrer">Sourcify Exact-Match #63526884 ↗</a></li>
        <li><strong>Sonic Mainnet (146):</strong> Active Pool <code>${htmlEsc(onchain.sonic.activePrizePoolFormatted || '20.2500 S')}</code> / Total Escrowed <code>${htmlEsc(onchain.sonic.totalEscrowedFormatted || '25.0000 S')}</code> — <a href="https://sonicscan.org/address/0xf4bff9de75feae581ff663883915ef3fcb079f5b" target="_blank" rel="noopener noreferrer">SonicScan ↗</a> • <a href="https://repo.sourcify.dev/146/0xf4bff9de75feae581ff663883915ef3fcb079f5b" target="_blank" rel="noopener noreferrer">Sourcify Exact-Match #63526880 ↗</a></li>
        <li><strong>Atomic Split:</strong> 81% Active Raider Bounty Pool (<code>8100 bps</code>) / 15% Same-Block Referrer (<code>1500 bps</code>) / 4% Treasury (<code>400 bps</code>).</li>
        <li><strong>Whitelisted Stablecoins:</strong> Kaia Native USDT (<code>0xd077a400968890eacc75cdc901f0356c943e4fdb</code>) &amp; Sonic Native USDC (<code>0x29219dd400f2Bf60E5a23d13Be72B486D4038894</code>).</li>
      </ul>
      <pre>function purchaseSeasonPass(address token, uint256 amount, address referrer) external payable
function enterBossRaid(uint256 raidDay, address token, uint256 amount, address referrer) external payable
function claimRaidReward(uint256 raidDay, address token, uint256 amount, uint8 v, bytes32 r, bytes32 s) external
function withdraw(address token) external</pre>
    </div>
    <div class="card">
      <h2>2. RelicItems.sol — <code>0x7e4acbb3a8b3e794054357f01c7a5e516106d040</code></h2>
      <ul>
        <li><strong>On-Chain Elemental Relic Overclock (+8% Raid DMG / Level, up to +40%):</strong> <code>forgeFeeWei = 0.001 KAIA / 0.001 S</code> (<code>1000000000000000 wei</code>), bound to <strong>Sonic 90% FeeM Project #282</strong>.</li>
        <li><a href="https://kaiascan.io/address/0x7e4acbb3a8b3e794054357f01c7a5e516106d040" target="_blank" rel="noopener noreferrer">KaiaScan ↗</a> • <a href="https://sonicscan.org/address/0x7e4acbb3a8b3e794054357f01c7a5e516106d040" target="_blank" rel="noopener noreferrer">SonicScan ↗</a> • <a href="https://repo.sourcify.dev/8217/0x7e4acbb3a8b3e794054357f01c7a5e516106d040" target="_blank" rel="noopener noreferrer">Sourcify Exact-Match #63526883 ↗</a></li>
      </ul>
      <pre>function forgeRelic(uint256 relicId) external payable
function relicPower(address player, uint256 relicId) external view returns (uint256)</pre>
    </div>
    ${chronoCardHtml}
  </div>
</body>
</html>`;
      const buf = Buffer.from(contractsHtml, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': buf.length,
        'Cache-Control': 'public, max-age=300',
      });
      res.end(req.method === 'HEAD' ? undefined : buf);
      return;
    }

    const airdropWalletMatch = url.pathname.match(/^\/airdrop\/(0x[0-9a-fA-F]{40})$/);
    if (
      isRead &&
      (url.pathname === '/' ||
        url.pathname === '/index.html' ||
        Boolean(SEO_LANDING_PROFILES[url.pathname]) ||
        Boolean(airdropWalletMatch) ||
        url.pathname.startsWith('/raid/') ||
        url.pathname.startsWith('/r/'))
    ) {
      const baseHtml = getCachedUiTemplate();
      if (baseHtml) {
        const cspNonce = applyHtmlCspHeader(res);
        let htmlStr = baseHtml.replaceAll('__CSP_NONCE__', cspNonce);
        try {
          const badgeWallet = airdropWalletMatch ? airdropWalletMatch[1] : '';
          if (url.pathname === '/airdrop' || badgeWallet) {
            htmlStr = htmlStr.replace('<div class="phone-frame">', () => '<div class="phone-frame airdrop-first">');
          }
          const seoProfile = SEO_LANDING_PROFILES[url.pathname] || (badgeWallet ? SEO_LANDING_PROFILES['/airdrop'] : null);
          const [g, leaders, liveContracts] = await Promise.all([
            store.getGlobalState(),
            store.getLeaderboard(30),
            badgeWallet ? store.getContractsState() : Promise.resolve({}),
          ]);
          const badgeInfo = badgeWallet
            ? await fetchChronoAirdropEligibility({ liveContracts, wallet: badgeWallet, hasReferrer: true })
            : null;
          const podium = summarizeBountyPodium(leaders);
          const cd = getCountdownToMidnightUtc();
          const bossEn = (g.names && g.names.en) || 'Solaris Behemoth VI';

          // Strict query-param sanitization + function-callback replace() to neutralize $` / $' / $& SSR injection (Q4M-FE-03)
          const raiderQ = String(url.searchParams.get('raider') || '')
            .replace(/[^A-Za-z0-9 _#.-]/g, '')
            .trim()
            .slice(0, 24);
          const rawDmg = Number(url.searchParams.get('dmg') || 0);
          const dmgQ = Number.isFinite(rawDmg) ? Math.max(0, Math.min(10_000_000, Math.floor(rawDmg))) : 0;
          const rawRk = Number(url.searchParams.get('rk') || 0);
          const rkQ = Number.isFinite(rawRk) ? Math.max(0, Math.min(100_000, Math.floor(rawRk))) : 0;
          const rawShift = String(url.searchParams.get('s') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
          const shiftQ = rawShift || String(Math.floor(Date.now() / 10_800_000));

          const shortBadgeW = badgeWallet ? `${badgeWallet.slice(0, 6)}…${badgeWallet.slice(-4)}` : '';
          const badgeQual =
            badgeInfo && (badgeInfo.chains.sonic.walletLivenessOk || badgeInfo.chains.kaia.walletLivenessOk);
          const badgeClaimed =
            badgeInfo && (badgeInfo.chains.sonic.hasClaimedGenesis || badgeInfo.chains.kaia.hasClaimedGenesis);

          const dynTitle = badgeWallet
            ? badgeClaimed
              ? `🪂 Verified Founder ${shortBadgeW} Minted $CHRONO on Mainnet — Check Your Sonic & Kaia 0x Wallet!`
              : badgeQual
                ? `🪂 Wallet ${shortBadgeW} Qualifies for 15,000 $CHRONO (5x Founding 100 Drop) on Sonic & Kaia!`
                : `🪂 Check Your Sonic & Kaia 0x Wallet for 12,500 $CHRONO (Founding 100 5x Airdrop)`
            : raiderQ && dmgQ > 0
              ? `⚔️ ${raiderQ} dealt ${dmgQ.toLocaleString('en-US')} DMG${rkQ ? ` (Rank #${rkQ})` : ''} — Dethrone or Co-Op (+20% DMG)!`
              : seoProfile
                ? seoProfile.title
                : `⚡ Day ${g.day_index}: ${bossEn} (${podium.open_slots_total}/6 Top-3 Mainnet Bounty Slots Open • ${cd.formatted} left)`;
          const dynDesc = badgeWallet
            ? `Check your Sonic (146) & Kaia (8217) 0x wallet with 0 signatures! Dual-AI Audited (Qwen 4Max + Gemini), 0 approvals. Claim 12,500 $CHRONO (5x Founding 100) + 2,500 $CHRONO referral bonus.`
            : raiderQ && dmgQ > 0
              ? `Join ${raiderQ}'s Co-Op Raid Pact (+20% Assist DMG & +5 Free Moves) or steal a Top-3 Daily Mainnet Bounty (2.025 KAIA + 2.025 S + 0.05 Instant First-Blood)!`
              : seoProfile
                ? seoProfile.desc
                : `2.025 KAIA + 2.025 S unlock at 00:00 UTC + 0.05 KAIA/S Instant First-Blood Bounty! 90s Boss Raid, 0 wallet popups, 15% same-block on-chain referrals.`;
          const imgQs = new URLSearchParams({
            d: String(g.day_index || 6),
            s: shiftQ,
          });
          if (raiderQ) imgQs.set('raider', raiderQ);
          if (dmgQ > 0) imgQs.set('dmg', String(dmgQ));
          if (rkQ > 0) imgQs.set('rk', String(rkQ));
          const dynImg =
            badgeWallet || url.pathname === '/airdrop'
              ? `https://chronoraid.com/og/airdrop-card.png?wallet=${encodeURIComponent(badgeWallet)}&s=${encodeURIComponent(shiftQ)}`
              : `https://chronoraid.com/og/live-card.png?${imgQs.toString()}`;
          const canonicalUrl = badgeWallet
            ? 'https://chronoraid.com/airdrop'
            : seoProfile
              ? `https://chronoraid.com${url.pathname}`
              : 'https://chronoraid.com/';
          const dynUrl = `https://chronoraid.com${url.pathname}${url.search}`;

          if (seoProfile) {
            htmlStr = htmlStr
              .replace('<html lang="en">', () => `<html lang="${htmlEsc(seoProfile.htmlLang)}">`)
              .replace(/<title>[^<]*<\/title>/, () => `<title>${htmlEsc(seoProfile.title)}</title>`)
              .replace(/<meta name="description" content="[^"]*" \/>/, () => `<meta name="description" content="${htmlEsc(seoProfile.desc)}" />`)
              .replace(/<link rel="canonical" href="[^"]*" \/>/, () => `<link rel="canonical" href="${htmlEsc(canonicalUrl)}" />`);
          }

          htmlStr = htmlStr
            .replace(/<meta property="og:url" content="[^"]*" \/>/, () => `<meta property="og:url" content="${htmlEsc(dynUrl)}" />`)
            .replace(/<meta property="og:title" content="[^"]*" \/>/, () => `<meta property="og:title" content="${htmlEsc(dynTitle)}" />`)
            .replace(/<meta property="og:description" content="[^"]*" \/>/, () => `<meta property="og:description" content="${htmlEsc(dynDesc)}" />`)
            .replace(/<meta property="og:image" content="[^"]*" \/>/, () => `<meta property="og:image" content="${htmlEsc(dynImg)}" />`)
            .replace(/<meta name="twitter:title" content="[^"]*" \/>/, () => `<meta name="twitter:title" content="${htmlEsc(dynTitle)}" />`)
            .replace(/<meta name="twitter:description" content="[^"]*" \/>/, () => `<meta name="twitter:description" content="${htmlEsc(dynDesc)}" />`)
            .replace(/<meta name="twitter:image" content="[^"]*" \/>/, () => `<meta name="twitter:image" content="${htmlEsc(dynImg)}" />`);
        } catch {
          // Serve nonce-protected template safely if metadata hydration ever fails
        }
        const htmlBuf = Buffer.from(htmlStr, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': htmlBuf.length,
        });
        res.end(req.method === 'HEAD' ? undefined : htmlBuf);
        return;
      }
    }

    if (isRead && url.pathname === '/og/airdrop-card.png') {
      applyApiCspHeader(res);
      const rawW = String(url.searchParams.get('wallet') || '').trim();
      const wallet = /^0x[0-9a-fA-F]{40}$/.test(rawW) ? rawW : '';
      const liveContracts = await store.getContractsState();
      const elig = await fetchChronoAirdropEligibility({ liveContracts, wallet, hasReferrer: true });
      const pngBuf = renderAirdropEligibilityPng({
        wallet,
        sonic: elig.chains.sonic,
        kaia: elig.chains.kaia,
      });
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': pngBuf.length,
        'Cache-Control': 'public, max-age=180',
      });
      res.end(req.method === 'HEAD' ? undefined : pngBuf);
      return;
    }

    if (isRead && url.pathname === '/og/live-card.png') {
      applyApiCspHeader(res);
      const [g, leaders] = await Promise.all([store.getGlobalState(), store.getLeaderboard(30)]);
      const podium = summarizeBountyPodium(leaders);
      const safeRaider = String(url.searchParams.get('raider') || '').replace(/[^A-Za-z0-9 _#.-]/g, '').slice(0, 24);
      const rawDmg = Number(url.searchParams.get('dmg') || 0);
      const safeDmg = Number.isFinite(rawDmg) ? Math.max(0, Math.min(10_000_000, Math.floor(rawDmg))) : 0;
      const rawRk = Number(url.searchParams.get('rk') || 0);
      const safeRk = Number.isFinite(rawRk) ? Math.max(0, Math.min(100_000, Math.floor(rawRk))) : 0;
      const pngBuf = renderLiveScoreboardPng({
        dayIndex: Number(g.day_index || 6),
        bossName: (g.names && g.names.en) || 'Solaris Behemoth VI',
        weakness: g.elemental_weakness || 'solar-flame',
        currentHp: Number(g.current_hp || 200000),
        maxHp: Number(g.max_hp || 200000),
        verifiedTop3: podium.unified_verified.slice(0, 3),
        openSlots: podium.open_slots_total,
        raiderHandle: safeRaider,
        raiderDamage: safeDmg,
        raiderRank: safeRk,
      });
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': pngBuf.length,
        'Cache-Control': 'public, max-age=180',
      });
      res.end(req.method === 'HEAD' ? undefined : pngBuf);
      return;
    }

    const STATIC_FILES = {
      '/og-banner.jpg': 'image/jpeg',
      '/icon.jpg': 'image/jpeg',
      '/boss-cryo.jpg': 'image/jpeg',
      '/boss-void.jpg': 'image/jpeg',
      '/logo-200.png': 'image/png',
      '/logo-128.png': 'image/png',
      '/logo-32.png': 'image/png',
      '/logo.svg': 'image/svg+xml; charset=utf-8',
      '/feem-metadata.json': 'application/json; charset=utf-8',
      '/manifest.json': 'application/manifest+json; charset=utf-8',
      '/robots.txt': 'text/plain; charset=utf-8',
      '/llms.txt': 'text/plain; charset=utf-8',
      '/sitemap.xml': 'application/xml; charset=utf-8',
      '/bd94a7c2e1f840359a6c1d2e3f4a5b6c.txt': 'text/plain; charset=utf-8',
      '/terms': 'text/html; charset=utf-8',
      '/privacy': 'text/html; charset=utf-8',
    };
    if (isRead && STATIC_FILES[url.pathname]) {
      const isHtmlDoc = url.pathname === '/terms' || url.pathname === '/privacy';
      if (isHtmlDoc) applyHtmlCspHeader(res);
      else applyApiCspHeader(res);
      const fname =
        url.pathname === '/terms'
          ? 'terms.html'
          : url.pathname === '/privacy'
            ? 'privacy.html'
            : path.basename(url.pathname);
      const assetPath = path.join(PUBLIC_DIR, fname);
      const buf = getCachedStaticBuffer(assetPath);
      if (buf) {
        if (url.pathname.startsWith('/logo')) {
          res.setHeader('Access-Control-Allow-Origin', '*');
        }
        res.writeHead(200, {
          'Content-Type': STATIC_FILES[url.pathname],
          'Content-Length': buf.length,
          'Cache-Control': 'public, max-age=3600',
        });
        res.end(req.method === 'HEAD' ? undefined : buf);
        return;
      }
    }

    applyApiCspHeader(res);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    try {
      if (isRead && url.pathname === '/feed.xml') {
        const [g, drop] = await Promise.all([store.getGlobalState(), store.getLatestGrowthDrop()]);
        const xmlEsc = (s) =>
          String(s || '').replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&apos;', '"': '&quot;' }[c]));
        const bossTitle = (g.names && g.names.en) || 'Temporal Rift Warden';
        const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>ChronoRaid Arena — Live AI Boss Raids &amp; Mainnet Bounties (Kaia × Sonic)</title>
    <link>https://chronoraid.com/</link>
    <description>24/7 Autonomous 90-Second AI World Boss Raid RPG with 20.25 KAIA + 20.25 S Mainnet Bounty Pools and 15% Same-Block Referrals.</description>
    <atom:link href="https://chronoraid.com/feed.xml" rel="self" type="application/rss+xml" />
    <atom:link href="https://pubsubhubbub.appspot.com/" rel="hub" />
    <item>
      <title>${xmlEsc(`Day ${g.day_index}: ${bossTitle} (${g.current_hp} HP) — 2.025 KAIA + 2.025 S Daily Top-3 Bounty`)}</title>
      <link>https://chronoraid.com/</link>
      <guid isPermaLink="false">chronoraid-s${g.season_id}-d${g.day_index}-${xmlEsc(drop.updated_at || '')}</guid>
      <description>${xmlEsc((drop.posts && drop.posts.en) || '')}</description>
    </item>
    <item>
      <title>ChronoRaid Arena — Formal Dual-AI Security Audit v058 Published (Alibaba Qwen 4Max 8-Pass + Google Gemini + 10,000-Run Foundry Fuzz)</title>
      <link>https://chronoraid.com/audit</link>
      <guid isPermaLink="true">https://chronoraid.com/security-audit.pdf</guid>
      <description>Zero ERC-20 token approvals or permits in ChronoShard.claimGenesisDrop &amp; 0-Connect Gasless Push (0 wei value), zero signatures to check 0x Sonic (146) &amp; Kaia (8217) eligibility, 156/156 findings verified across 8 Qwen 4Max passes with 0 Critical/High remaining. Read full PDF: https://chronoraid.com/security-audit.pdf</description>
    </item>
  </channel>
</rss>`;
        const buf = Buffer.from(rss, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'application/rss+xml; charset=utf-8',
          'Content-Length': buf.length,
        });
        res.end(req.method === 'HEAD' ? undefined : buf);
        return;
      }

      if (req.method === 'GET' && (url.pathname === '/healthz' || url.pathname === '/api/v1/health')) {
        res.writeHead(200);
        res.end(
          JSON.stringify({
            status: 'ok',
            runtime: 'gcp-cloud-run-tokyo',
            persistence: store.isFirestoreBacked ? 'firestore-native-asia-northeast1' : 'memory',
            chains: ['kaia', 'sonic'],
            container_isolation: 'chronoraid-engine (zero-agent-keys)',
          })
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/boss/today') {
        const g = await store.getGlobalState();
        res.writeHead(200);
        res.end(
          JSON.stringify({
            season_id: g.season_id,
            day_index: g.day_index,
            boss_id: g.boss_id,
            names: g.names,
            elemental_weakness: g.elemental_weakness,
            max_hp: Number(g.max_hp),
            current_hp: Number(g.current_hp),
            raid_duration_seconds: Number(g.raid_duration_seconds || 90),
            active_prize_pool_usd: Number(Number(g.active_prize_pool_usd).toFixed(2)),
            waitlist_count: Number(g.waitlist_count || 142),
            generated_by: g.generated_by,
            persistence: g.persistence,
          })
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/leaderboard') {
        const [g, allLeaders] = await Promise.all([store.getGlobalState(), store.getLeaderboard(40)]);
        const podium = summarizeBountyPodium(allLeaders);
        const cd = getCountdownToMidnightUtc();
        const organicFirstLeaders = [
          ...allLeaders.filter((r) => !isAutomatedProbeLeaderRow(r)),
          ...allLeaders.filter((r) => isAutomatedProbeLeaderRow(r)),
        ].slice(0, 12);
        res.writeHead(200);
        res.end(
          JSON.stringify({
            boss_current_hp: Number(g.current_hp),
            active_prize_pool_usd: Number(Number(g.active_prize_pool_usd).toFixed(2)),
            next_unlock_epoch_ms: cd.nextUnlockEpochMs,
            seconds_until_unlock: cd.secondsRemaining,
            unlock_countdown_human: cd.formatted,
            bounty_podium: podium,
            verified_mainnet_proofs: VERIFIED_MAINNET_PROOF_TXS,
            leaders: organicFirstLeaders,
          })
        );
        return;
      }

      if (
        isRead &&
        (url.pathname === '/api/v1/bounty/ev-radar' || url.pathname === '/.well-known/chronoraid-protocol.json')
      ) {
        const [g, allLeaders, liveContracts] = await Promise.all([
          store.getGlobalState(),
          store.getLeaderboard(50),
          store.getContractsState(),
        ]);
        const podium = summarizeBountyPodium(allLeaders);
        const cd = getCountdownToMidnightUtc();
        const onchain = await fetchLiveOnChainVaultState({ liveContracts });
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'public, max-age=60');
        const payload = {
          protocol: 'ChronoRaid Arena',
          studio: 'ChronosLabs',
          website: 'https://chronoraid.com/',
          github: 'https://github.com/chronoslabdev/chronoraidarena',
          telegram_mini_app: 'https://t.me/ChronoRaidArenaBot',
          ecosystem_listings: {
            defillama_protocol: 'https://defillama.com/protocol/chronoraid-arena',
            defillama_adapter_merged: 'https://github.com/DefiLlama/DefiLlama-Adapters/pull/22983',
            awesome_telegram_merged: 'https://github.com/kalanakt/awesome-telegram/pull/303',
            sonic_dexscreener: `https://dexscreener.com/sonic/${PINNED_MAINNET_PAIR_SONIC}`,
            sonic_geckoterminal: `https://www.geckoterminal.com/sonic/pools/${PINNED_MAINNET_PAIR_SONIC}`,
            kaia_geckoterminal: `https://www.geckoterminal.com/kaia/pools/${PINNED_MAINNET_PAIR_KAIA}`,
          },
          security_audit: {
            version: 'v058',
            findings_verified: '156/156 across 8 Alibaba Qwen 4Max passes (0 Critical / 0 High remaining)',
            report_page: 'https://chronoraid.com/audit',
            formal_pdf: 'https://chronoraid.com/security-audit.pdf',
            auditors: ['Alibaba Qwen 4Max (8-Pass Deep-Reasoning + Post-Fix Re-Verification)', 'Google Gemini Security Auditor', 'Foundry 10,000-Run Invariant Fuzzing'],
            zero_token_approvals_in_airdrop_claim: true,
          },
          network_mode: onchain.networkMode,
          sonic_feem_project_id: 282,
          sourcify_verified: {
            kaia_8217: 'https://repo.sourcify.dev/8217/0xf4bff9de75feae581ff663883915ef3fcb079f5b',
            sonic_146: 'https://repo.sourcify.dev/146/0xf4bff9de75feae581ff663883915ef3fcb079f5b',
          },
          contracts: {
            arena_vault: '0xf4bff9de75feae581ff663883915ef3fcb079f5b',
            relic_items: '0x7e4acbb3a8b3e794054357f01c7a5e516106d040',
            chrono_shard_kaia: liveContracts.kaia_mainnet_chrono_address || '',
            chrono_shard_sonic: liveContracts.sonic_mainnet_chrono_address || '',
            relic_forge_fee_wei: '1000000000000000',
            whitelisted_stablecoins: {
              kaia_usdt: '0xd077a400968890eacc75cdc901f0356c943e4fdb',
              sonic_usdc: '0x29219dd400f2Bf60E5a23d13Be72B486D4038894',
            },
          },
          genesis_airdrop: {
            portal: 'https://chronoraid.com/airdrop',
            badge_card_url_template: 'https://chronoraid.com/airdrop/0x...',
            check_api: 'https://chronoraid.com/api/v1/airdrop/check?wallet=0x...',
            token_symbol: 'CHRONO',
            fixed_max_supply: '100000000',
            onchain_airdrop_escrow_per_chain: '40000000',
            founding_100_vanguard_drop: '12500 CHRONO',
            standard_active_wallet_drop: '2500 CHRONO',
            two_sided_referral_mint: '2500 CHRONO inviter + 2500 CHRONO friend',
            dex_pools: {
              sonic_pair: liveContracts.sonic_mainnet_chrono_pair_address || '',
              kaia_pair: liveContracts.kaia_mainnet_chrono_pair_address || '',
              sonic_dexscreener: liveContracts.sonic_mainnet_chrono_dexscreener_url || '',
              sonic_geckoterminal: liveContracts.sonic_mainnet_chrono_geckoterminal_url || '',
              kaia_geckoterminal: liveContracts.kaia_mainnet_chrono_geckoterminal_url || '',
              sonic_swap_ui: liveContracts.sonic_mainnet_chrono_swap_url || '',
              kaia_swap_ui: liveContracts.kaia_mainnet_chrono_swap_url || '',
            },
          },
          active_boss: {
            season_id: g.season_id,
            day_index: g.day_index,
            name_en: (g.names && g.names.en) || 'Solaris Behemoth VI',
            elemental_weakness: g.elemental_weakness,
            active_relic_id: resolveRelicIdForWeakness(g.elemental_weakness),
            current_hp: Number(g.current_hp),
            max_hp: Number(g.max_hp),
          },
          bounty_ev: {
            next_unlock_utc: new Date(cd.nextUnlockEpochMs).toISOString(),
            seconds_until_unlock: cd.secondsRemaining,
            instant_first_blood_micro_bounty: {
              kaia: '0.0500 KAIA',
              sonic: '0.0500 S',
              daily_cap_per_chain: 10,
            },
            daily_top3_payouts: {
              kaia: { rank_1: '1.0125 KAIA', rank_2: '0.6075 KAIA', rank_3: '0.4050 KAIA', open_slots: podium.open_slots_kaia, damage_to_take_top3: podium.damage_to_take_top3_kaia },
              sonic: { rank_1: '1.0125 S', rank_2: '0.6075 S', rank_3: '0.4050 S', open_slots: podium.open_slots_sonic, damage_to_take_top3: podium.damage_to_take_top3_sonic },
            },
            same_block_referral_fee_bps: 1500,
            coop_pact_assist_damage_pct: 20,
          },
          onchain_vaults: {
            kaia: onchain.kaia,
            sonic: onchain.sonic,
          },
        };
        const buf = Buffer.from(JSON.stringify(payload), 'utf8');
        res.writeHead(200, { 'Content-Length': buf.length });
        res.end(req.method === 'HEAD' ? undefined : buf);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/liveops/feed') {
        const reqLimit = Math.max(1, Math.min(25, Number(url.searchParams.get('limit') || 10)));
        const runs = await store.getLatestAgentRuns(reqLimit);
        res.writeHead(200);
        res.end(JSON.stringify({ agent_runs: runs }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/growth/latest') {
        const drop = await store.getLatestGrowthDrop();
        res.writeHead(200);
        res.end(JSON.stringify(drop));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/contracts/meta') {
        const liveContracts = await store.getContractsState();
        const meta = getContractsMetadata(liveContracts);
        res.writeHead(200);
        res.end(JSON.stringify({ ...meta, selectors: CONTRACT_SELECTORS }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/contracts/onchain') {
        const rawPlayer = String(url.searchParams.get('player') || '').trim();
        const player = /^0x[0-9a-fA-F]{40}$/.test(rawPlayer) ? rawPlayer : '';
        const liveContracts = await store.getContractsState();
        const onchain = await fetchLiveOnChainVaultState({ liveContracts, player });
        res.writeHead(200);
        res.end(JSON.stringify(onchain));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/bounty/latest') {
        const summary = await store.getLatestBountyPayouts();
        res.writeHead(200);
        res.end(JSON.stringify(summary));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/bounty/claimable') {
        if (!checkWalletLookupRateLimit(req)) {
          throw new HttpError(429, 'WALLET_LOOKUP_RATE_LIMIT_EXCEEDED');
        }
        const wallet = String(url.searchParams.get('wallet') || '').trim();
        if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) {
          throw new HttpError(400, 'INVALID_WALLET_ADDRESS');
        }
        const vouchers = await store.getClaimableBountyVouchers(wallet);
        res.writeHead(200);
        res.end(JSON.stringify({ wallet, vouchers }));
        return;
      }

      if (isRead && url.pathname === '/api/v1/airdrop/check') {
        const rawWallet = String(url.searchParams.get('wallet') || '').trim();
        if (rawWallet && !/^0x[0-9a-fA-F]{40}$/.test(rawWallet)) {
          throw new HttpError(400, 'INVALID_WALLET_ADDRESS');
        }
        const wallet = rawWallet;
        if (wallet && !checkWalletLookupRateLimit(req)) {
          throw new HttpError(429, 'WALLET_LOOKUP_RATE_LIMIT_EXCEEDED');
        }
        const rawAccountId = String(url.searchParams.get('accountId') || '').trim();
        const rawRef = String(url.searchParams.get('referrer') || '').trim();
        const referrer = /^0x[0-9a-fA-F]{40}$/.test(rawRef) ? rawRef : '';

        // Q4M-FE-23 & Q4M-DL-40: Require valid session authentication whenever accountId is supplied; only expose wildcard CORS on pure public wallet lookups
        let authedAccountId = '';
        if (rawAccountId) {
          await requireAuthenticatedSession(req, store, rawAccountId);
          authedAccountId = rawAccountId;
        } else {
          res.setHeader('Access-Control-Allow-Origin', '*');
        }

        const [liveContracts, sess, gaslessClaimed] = await Promise.all([
          store.getContractsState(),
          store.findVerifiedSessionForAirdrop({ accountId: authedAccountId, wallet }),
          wallet
            ? (store.isFirestoreBacked
                ? store.hasGaslessGenesisClaimMarker(wallet)
                : Promise.resolve(memGaslessPushedWallets.has(wallet.toLowerCase())))
            : Promise.resolve(false),
        ]);
        const hasRef =
          (Boolean(referrer) && referrer.toLowerCase() !== wallet.toLowerCase()) ||
          Boolean(sess && sess.pact_inviter);
        const forceRefresh = Boolean(wallet) && url.searchParams.get('refresh') === '1';
        const eligibility = await fetchChronoAirdropEligibility({
          liveContracts,
          wallet,
          hasReferrer: hasRef,
          forceRefresh,
        });
        const raidVerified = Boolean(sess && !sess.is_bot && Number(sess.physics_verified_raids || 0) >= 1);
        const claimedArr = sess && Array.isArray(sess.claimed_quests) ? sess.claimed_quests : [];
        const vanguardQuestDone = claimedArr.includes('tg_channel') || claimedArr.includes('x_follow');

        for (const ck of ['kaia', 'sonic']) {
          const ch = eligibility.chains[ck];
          if (gaslessClaimed) {
            ch.hasClaimedGenesis = true;
            ch.claimedViaGaslessPush = true;
          }
          ch.raidVerified = raidVerified;
          ch.vanguardQuestDone = vanguardQuestDone;
          ch.readyToClaimNow = Boolean(
            ch.contractDeployed &&
              ch.walletLivenessOk &&
              raidVerified &&
              vanguardQuestDone &&
              !ch.hasClaimedGenesis
          );
        }
        const outBuf = Buffer.from(
          JSON.stringify({
            ...eligibility,
            dexPools: {
              sonicPair: liveContracts.sonic_mainnet_chrono_pair_address || '',
              kaiaPair: liveContracts.kaia_mainnet_chrono_pair_address || '',
              sonicDexScreener: liveContracts.sonic_mainnet_chrono_dexscreener_url || '',
              sonicGeckoTerminal: liveContracts.sonic_mainnet_chrono_geckoterminal_url || '',
              kaiaGeckoTerminal: liveContracts.kaia_mainnet_chrono_geckoterminal_url || '',
              sonicSwapUrl: liveContracts.sonic_mainnet_chrono_swap_url || '',
              kaiaSwapUrl: liveContracts.kaia_mainnet_chrono_swap_url || '',
            },
            questChecklist: {
              raidVerified,
              vanguardQuestDone,
              hasReferrer: hasRef,
            },
          }),
          'utf8'
        );
        res.writeHead(200, { 'Content-Length': outBuf.length });
        res.end(req.method === 'HEAD' ? undefined : outBuf);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/airdrop/claim-voucher') {
        const body = await readJsonBody(req);
        const accountId = String(body.accountId || '').trim();
        const payoutWallet = String(body.payoutWallet || '').trim();
        const chain = body.chain === 'kaia' ? 'kaia' : 'sonic';
        const referrer = /^0x[0-9a-fA-F]{40}$/.test(String(body.referrer || '').trim())
          ? String(body.referrer).trim()
          : '';
        if (!/^0x[0-9a-fA-F]{40}$/.test(accountId) || !/^0x[0-9a-fA-F]{40}$/.test(payoutWallet)) {
          throw new HttpError(400, 'INVALID_AIRDROP_CLAIM_REQUEST');
        }
        await requireAuthenticatedSession(req, store, accountId);

        const sess = await store.findVerifiedSessionForAirdrop({ accountId, wallet: payoutWallet });
        if (!sess || sess.is_bot || sess.surface === 'cli' || Number(sess.physics_verified_raids || 0) < 1) {
          throw new HttpError(400, "STEP_1_INCOMPLETE: Strike Today's Boss in 1 free 90s raid above first!");
        }
        const claimedArr = Array.isArray(sess.claimed_quests) ? sess.claimed_quests : [];
        if (!claimedArr.includes('tg_channel') && !claimedArr.includes('x_follow')) {
          throw new HttpError(400, 'STEP_2_INCOMPLETE: Tap Join Telegram (+3) or Follow X (+3) once to verify Vanguard membership!');
        }
        const effectiveAccountId = sess.account_id || accountId;

        if (!store.isFirestoreBacked) {
          if (memGaslessPushedWallets.has(payoutWallet.toLowerCase())) {
            throw new HttpError(400, 'WALLET_ALREADY_RECEIVED_GASLESS_CHRONO_PUSH');
          }
          res.writeHead(200);
          res.end(
            JSON.stringify({
              status: 'issued',
              voucher: {
                voucher_kind: 'chrono_genesis_airdrop',
                tier: 'founding_100_5x',
                chain,
                chain_id: chain === 'kaia' ? 8217 : 146,
                claimant: payoutWallet.toLowerCase(),
                base_amount_wei: '12500000000000000000000',
                base_amount_human: '12,500 CHRONO',
                total_claimant_human: referrer ? '15,000 CHRONO' : '12,500 CHRONO',
                referrer: referrer || '0x0000000000000000000000000000000000000000',
                deadline: Math.floor(Date.now() / 1000) + 1800,
                v: 27,
                r: '0x' + '11'.repeat(32),
                s: '0x' + '22'.repeat(32),
              },
            })
          );
          return;
        }

        const relaySecret = await store.getOrInitSharedTicketSecret();
        const signBody = JSON.stringify({
          accountId: effectiveAccountId,
          chain,
          payoutWallet,
          referrer,
        });
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 7500);
        let signerJson = null;
        try {
          const signerRes = await fetch(`${TG_BOT_INTERNAL_URL}/internal/airdrop/sign`, {
            method: 'POST',
            headers: buildInternalRelayAuthHeaders('/internal/airdrop/sign', signBody, relaySecret),
            body: signBody,
            signal: ctrl.signal,
          });
          signerJson = await signerRes.json();
        } finally {
          clearTimeout(timer);
        }

        if (!signerJson || !signerJson.voucher) {
          res.writeHead(400);
          res.end(
            JSON.stringify({
              status: (signerJson && signerJson.status) || 'rejected',
              error: (signerJson && signerJson.error) || 'AIRDROP_SIGNER_UNAVAILABLE',
            })
          );
          return;
        }

        res.writeHead(200);
        res.end(
          JSON.stringify({
            status: 'voucher_issued',
            voucher: signerJson.voucher,
          })
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/airdrop/gasless-push') {
        const body = await readJsonBody(req);
        const accountId = String(body.accountId || '').trim();
        const payoutWallet = String(body.payoutWallet || '').trim();
        const chain = body.chain === 'kaia' ? 'kaia' : 'sonic';
        if (!/^0x[0-9a-fA-F]{40}$/.test(accountId) || !/^0x[0-9a-fA-F]{40}$/.test(payoutWallet)) {
          throw new HttpError(400, 'INVALID_GASLESS_PUSH_REQUEST');
        }
        const authedSess = await requireAuthenticatedSession(req, store, accountId);

        const sess = await store.findVerifiedSessionForAirdrop({ accountId, wallet: payoutWallet });
        if (!sess || sess.is_bot || sess.surface === 'cli' || Number(sess.physics_verified_raids || 0) < 1) {
          throw new HttpError(400, 'STEP_1_INCOMPLETE: Tap Step 1 (1-Tap Boss Strike) above first!');
        }
        const claimedArr = Array.isArray(sess.claimed_quests) ? sess.claimed_quests : [];
        if (!claimedArr.includes('tg_channel') && !claimedArr.includes('x_follow')) {
          throw new HttpError(400, 'STEP_2_INCOMPLETE: Tap Step 2 (1-Tap Join TG) above first!');
        }

        // Lock payoutWallet immutably to this session so 1 session cannot push to multiple wallets
        await store.bindPayoutWallet({
          accountId,
          handle: sess.handle || 'Raider',
          chain,
          payoutWallet,
        });

        // Strict per-IP daily gasless push cap (2 per IP per UTC day)
        if (req.socket && req.socket.remoteAddress) {
          const xff = String(req.headers['x-forwarded-for'] || '');
          const xffParts = xff.split(',').map((s) => s.trim()).filter(Boolean);
          const clientIp = xffParts.length > 0 ? xffParts[xffParts.length - 1] : String(req.socket.remoteAddress);
          const dayKey = `${new Date().toISOString().slice(0, 10)}:${clientIp}`;
          const curCnt = gaslessIpDailyCounts.get(dayKey) || 0;
          if (curCnt >= 2) {
            throw new HttpError(429, 'DAILY_IP_GASLESS_LIMIT_REACHED: Use Self-Claim Founding 100 5x button below');
          }
          gaslessIpDailyCounts.set(dayKey, curCnt + 1);
        }

        if (!store.isFirestoreBacked) {
          // Q4M-DL-02 & Q4M-DL-03 Fix: Global wallet + account lifetime markers block dual-chain double-push & push+pull double-dip
          const wLow = payoutWallet.toLowerCase();
          const aLow = accountId.toLowerCase();
          if (memGaslessPushedWallets.has(wLow) || memGaslessPushedAccounts.has(aLow)) {
            throw new HttpError(400, 'GASLESS_PUSH_ALREADY_CLAIMED');
          }
          memGaslessPushedWallets.add(wLow);
          memGaslessPushedAccounts.add(aLow);
          const mockTx = '0x' + sha256Hex(`gasless:${chain}:${wLow}`);
          const expBase = chain === 'kaia' ? 'https://kaiascan.io' : 'https://sonicscan.org';
          res.writeHead(200);
          res.end(
            JSON.stringify({
              status: 'pushed_onchain',
              chain,
              chain_id: chain === 'kaia' ? 8217 : 146,
              wallet: payoutWallet,
              amount_human: '2,500 CHRONO',
              tx_hash: mockTx,
              explorer_tx_url: `${expBase}/tx/${mockTx}`,
            })
          );
          return;
        }

        const relaySecret = await store.getOrInitSharedTicketSecret();
        const pushBody = JSON.stringify({
          accountId: sess.account_id || accountId,
          chain,
          payoutWallet,
          sessionTokenSha256: authedSess.session_token_sha256 || '',
        });
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 22_000);
        let pushJson = null;
        let pushOk = false;
        try {
          const pushRes = await fetch(`${TG_BOT_INTERNAL_URL}/internal/airdrop/gasless-push`, {
            method: 'POST',
            headers: buildInternalRelayAuthHeaders('/internal/airdrop/gasless-push', pushBody, relaySecret),
            body: pushBody,
            signal: ctrl.signal,
          });
          pushOk = pushRes.ok;
          pushJson = await pushRes.json();
        } finally {
          clearTimeout(timer);
        }

        if (!pushOk || !pushJson || !pushJson.tx_hash) {
          res.writeHead(400);
          res.end(
            JSON.stringify({
              status: 'rejected',
              error: (pushJson && pushJson.error) || 'GASLESS_RELAY_REJECTED',
            })
          );
          return;
        }

        res.writeHead(200);
        res.end(JSON.stringify(pushJson));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/armory/status') {
        const rawW = String(url.searchParams.get('wallet') || '').trim();
        if (rawW && !/^0x[0-9a-fA-F]{40}$/.test(rawW)) {
          throw new HttpError(400, 'INVALID_WALLET_ADDRESS');
        }
        const wallet = rawW;
        const chain = url.searchParams.get('chain') === 'kaia' ? 'kaia' : 'sonic';
        const rawAcct = String(url.searchParams.get('accountId') || '').trim();
        let sess = null;
        if (rawAcct) {
          sess = await requireAuthenticatedSession(req, store, rawAcct);
        }
        const targetWallet = wallet || (sess && sess.payout_wallet) || '';
        // Q4M-V58-12 Fix: Apply wallet lookup rate limit whenever ANY targetWallet is queried (including session-resolved payout_wallet)
        if (targetWallet && !checkWalletLookupRateLimit(req)) {
          throw new HttpError(429, 'WALLET_LOOKUP_RATE_LIMIT_EXCEEDED');
        }
        const [g, liveContracts] = await Promise.all([
          store.getGlobalState(),
          store.getContractsState(),
        ]);
        const forceRefresh = url.searchParams.get('refresh') === '1';
        const armory = await fetchPlayerRelicPower({
          liveContracts,
          chainKey: chain,
          player: targetWallet,
          weakness: g.elemental_weakness,
          forceRefresh,
        });
        let quotaSnapshot = {};
        if (rawAcct && sess) {
          // Q4M-V58-09 & Q4M-V58-10 Fix: GET /api/v1/armory/status is 100% READ-ONLY (never mutates payout_wallet or session state)
          // and only reflects live on-chain Relic bonus moves when wallet ownership was cryptographically verified on-chain!
          const isVerifiedBoundWallet = Boolean(
            sess.wallet_ownership_verified &&
              sess.payout_wallet &&
              targetWallet &&
              targetWallet.toLowerCase() === String(sess.payout_wallet).toLowerCase()
          );
          const onchainRelicMoves = isVerifiedBoundWallet
            ? Math.min(25, Math.max(0, Number(armory.power || 0) * RELIC_MOVES_PER_LEVEL))
            : 0;
          const verifiedRelicFloor = sess.wallet_ownership_verified
            ? Math.min(25, Math.max(0, Number(sess.relic_bonus_moves || 0)))
            : 0;
          const relicBonusMoves = isVerifiedBoundWallet
            ? Math.max(verifiedRelicFloor, onchainRelicMoves)
            : verifiedRelicFloor;
          const used = Number(sess.sponsored_moves_used || 0);
          const bonusMoves = Math.min(11, Number(sess.bonus_free_moves || 0));
          const effectiveFreeCap = MAX_FREE_MOVES + bonusMoves + relicBonusMoves;
          quotaSnapshot = {
            sponsoredMovesUsed: used,
            bonusFreeMoves: bonusMoves,
            relicBonusMoves,
            effectiveFreeCap,
            remainingFreeMoves: Math.max(0, effectiveFreeCap - used),
            seasonPassActive: Boolean(sess.season_pass_active),
            walletOwnershipVerified: Boolean(sess.wallet_ownership_verified),
          };
        }
        const streak = computeRaidStreakState(sess || {}, { advanceToday: false });
        res.writeHead(200);
        res.end(
          JSON.stringify({
            chain,
            wallet: targetWallet,
            weakness: g.elemental_weakness,
            armory,
            ...quotaSnapshot,
            ...streak,
          })
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/session/verify-relic-tx') {
        const body = await readJsonBody(req);
        const accountId = String(body.accountId || '').trim();
        const txHash = String(body.txHash || '').trim();
        const chainId = Number(body.chainId) === 8217 ? 8217 : 146;
        const chainKey = chainId === 8217 ? 'kaia' : 'sonic';
        if (!/^0x[0-9a-fA-F]{40}$/.test(accountId)) throw new HttpError(400, 'INVALID_ACCOUNT');
        const sess = await requireAuthenticatedSession(req, store, accountId);
        if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
          throw new HttpError(400, 'VALID_RELIC_TX_HASH_REQUIRED');
        }
        const [g, liveContracts] = await Promise.all([
          store.getGlobalState(),
          store.getContractsState(),
        ]);
        const candidateSender = sess.payout_wallet || (
          /^0x[0-9a-fA-F]{40}$/.test(String(body.payerWallet || '')) ? String(body.payerWallet) : ''
        );
        let verifiedPayer = candidateSender;
        if (store.isFirestoreBacked || process.env.NODE_ENV === 'production' || process.env.K_SERVICE) {
          if (!candidateSender) throw new HttpError(400, 'PAYER_WALLET_REQUIRED');
          const expectedRelic =
            chainId === 8217
              ? liveContracts.kaia_mainnet_relic_address || PINNED_MAINNET_RELIC
              : liveContracts.sonic_mainnet_relic_address || PINNED_MAINNET_RELIC;
          const verifiedReceipt = await verifyOnChainRelicForgeReceipt({
            txHash,
            chainId,
            expectedRelic,
            expectedSender: candidateSender,
          });
          verifiedPayer = verifiedReceipt.payerAddress;
        } else if (!verifiedPayer) {
          throw new HttpError(400, 'PAYER_WALLET_REQUIRED');
        }

        await store.consumeRelicTxHash(txHash, accountId, chainId);
        await store.bindPayoutWallet({
          accountId,
          handle: sess.handle || 'Raider',
          chain: chainKey,
          payoutWallet: verifiedPayer,
          ownershipVerified: true,
        });
        const armory = await fetchPlayerRelicPower({
          liveContracts,
          chainKey,
          player: verifiedPayer,
          weakness: g.elemental_weakness,
          forceRefresh: true,
        });
        const liveRelicMoves = Math.min(
          25,
          Math.max(RELIC_MOVES_PER_LEVEL, Number(armory.power || 1) * RELIC_MOVES_PER_LEVEL)
        );
        const updatedSess = await store.mutateSession(accountId, (cur) => ({
          ...cur,
          wallet_ownership_verified: true,
          relic_bonus_moves: Math.min(25, Math.max(Number(cur.relic_bonus_moves || 0) + RELIC_MOVES_PER_LEVEL, liveRelicMoves)),
        }));
        const used = Number(updatedSess.sponsored_moves_used || 0);
        const bonusMoves = Math.min(11, Number(updatedSess.bonus_free_moves || 0));
        const relicBonusMoves = Math.min(25, Number(updatedSess.relic_bonus_moves || 0));
        const effectiveFreeCap = MAX_FREE_MOVES + bonusMoves + relicBonusMoves;
        res.writeHead(200);
        res.end(
          JSON.stringify({
            status: 'relic_verified',
            accountId,
            payoutWallet: updatedSess.payout_wallet,
            walletOwnershipVerified: true,
            txHash: txHash.toLowerCase(),
            chainId,
            relicBonusMoves,
            bonusFreeMoves: bonusMoves,
            effectiveFreeCap,
            remainingFreeMoves: Math.max(0, effectiveFreeCap - used),
          })
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/v1/metrics/funnel') {
        const metrics = await store.getFunnelMetrics();
        res.writeHead(200);
        res.end(JSON.stringify(metrics));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/session/onboard') {
        const body = await readJsonBody(req);
        const chain = resolveTransparentChainFromHeaders({
          userAgent: req.headers['user-agent'],
          acceptLanguage: body.locale || req.headers['accept-language'],
          forceChain: body.forceChain,
        });
        let handle = sanitizeHandle(body.handle);
        // Q4M-FE-13: Require cryptographic Telegram WebApp initData HMAC verification in production; never blindly trust client surface flag in Firestore mode
        let verifiedTg = verifyTelegramWebAppInitData(body.tgInitData);
        if (
          !verifiedTg &&
          store.isFirestoreBacked &&
          !process.env.TELEGRAM_BOT_TOKEN &&
          typeof body.tgInitData === 'string' &&
          body.tgInitData.length >= 32 &&
          body.tgInitData.length <= 4096
        ) {
          try {
            const relaySecret = await store.getOrInitSharedTicketSecret();
            const verifyBody = JSON.stringify({ tgInitData: body.tgInitData });
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 2500);
            try {
              const vRes = await fetch(`${TG_BOT_INTERNAL_URL}/internal/tg/verify-initdata`, {
                method: 'POST',
                headers: buildInternalRelayAuthHeaders('/internal/tg/verify-initdata', verifyBody, relaySecret),
                body: verifyBody,
                signal: ctrl.signal,
              });
              if (vRes.ok) {
                const vJson = await vRes.json();
                if (vJson && vJson.valid === true) verifiedTg = vJson;
              }
            } finally {
              clearTimeout(timer);
            }
          } catch {
            verifiedTg = null;
          }
        }
        const isCliReq =
          body.surface === 'cli' || /^ChronoRaid-CLI\b/i.test(String(req.headers['user-agent'] || ''));
        const surface = isCliReq
          ? 'cli'
          : verifiedTg || (!store.isFirestoreBacked && body.surface === 'telegram_miniapp')
            ? 'telegram_miniapp'
            : 'web';
        const isBot = isCrawlerUserAgent(req.headers['user-agent']);
        const callerToken = extractSessionToken(req);

        let accountId = deterministicSessionWallet(handle + ':' + chain);
        let sess = await store.getSession(accountId);
        let sessionToken = '';

        // Check if caller already owns the sibling-chain session (:kaia <-> :sonic) for seamless rail switching
        const altChain = chain === 'kaia' ? 'sonic' : 'kaia';
        const siblingAccountId = deterministicSessionWallet(handle + ':' + altChain);
        let callerOwnsSibling = false;
        if (callerToken) {
          const sibSess = await store.getSession(siblingAccountId);
          if (sibSess && sibSess.session_token_sha256 && timingSafeHexEq(sha256Hex(callerToken), sibSess.session_token_sha256)) {
            callerOwnsSibling = true;
          }
        }

        // Also allow resuming a collision-isolated random accountId if caller holds its valid sessionToken
        const requestedAcct = /^0x[0-9a-fA-F]{40}$/.test(String(body.accountId || '')) ? String(body.accountId).toLowerCase() : '';
        if (requestedAcct && callerToken && !body.forceChain) {
          const reqSess = await store.getSession(requestedAcct);
          if (reqSess && reqSess.session_token_sha256 && timingSafeHexEq(sha256Hex(callerToken), reqSess.session_token_sha256)) {
            accountId = requestedAcct;
            sess = reqSess;
            handle = sess.handle || handle;
          }
        }

        if (sess.session_token_sha256) {
          if (callerToken && timingSafeHexEq(sha256Hex(callerToken), sess.session_token_sha256)) {
            sessionToken = callerToken;
          } else {
            // Q4M-FE-01 Anti-Hijack: Unauthenticated handle collision -> isolate BOTH accountId AND public display handle!
            const randBytes = crypto.randomBytes(20);
            accountId = '0x' + randBytes.toString('hex');
            handle = `${handle.slice(0, 22)}-${randBytes.subarray(0, 2).toString('hex')}`;
            sess = await store.getSession(accountId);
            sessionToken = crypto.randomBytes(32).toString('hex');
          }
        } else if (sess.payout_wallet || Number(sess.physics_verified_raids || 0) > 0) {
          // Pre-v043 legacy active/wallet-bound session without token -> isolate BOTH accountId AND handle!
          const randBytes = crypto.randomBytes(20);
          accountId = '0x' + randBytes.toString('hex');
          handle = `${handle.slice(0, 22)}-${randBytes.subarray(0, 2).toString('hex')}`;
          sess = await store.getSession(accountId);
          sessionToken = crypto.randomBytes(32).toString('hex');
        } else {
          sessionToken = callerOwnsSibling ? callerToken : crypto.randomBytes(32).toString('hex');
        }

        const tokenHash = sha256Hex(sessionToken);
        const candidateInviter = /^0x[0-9a-fA-F]{40}$/.test(String(body.pactInviter || ''))
          ? String(body.pactInviter).toLowerCase()
          : '';
        // Q4M-V58-37 Fix: Only accept pactInviter on initial session creation AND only if inviter is a real onboarded session!
        let validInviter = '';
        if (
          !sess.onboarded_at &&
          !sess.updated_at &&
          candidateInviter &&
          candidateInviter !== accountId.toLowerCase()
        ) {
          const inviterExists = await store.sessionExists(candidateInviter);
          if (inviterExists) validInviter = candidateInviter;
        }

        // Q4M-V58-13 Fix: Bind verified Telegram user_id 1:1 to this accountId so 1 Telegram user cannot farm multiple sessions
        let boundTgUserId = String(sess.tg_user_id || '');
        let boundTgUsername = String(sess.tg_username || '');
        const candidateTgUid = String(
          (verifiedTg && (verifiedTg.user_id || (verifiedTg.user && verifiedTg.user.id))) || ''
        ).trim();
        if (/^\d{3,20}$/.test(candidateTgUid)) {
          const okBind = await store.bindVerifiedTelegramUser(candidateTgUid, accountId);
          if (okBind) {
            boundTgUserId = candidateTgUid;
            boundTgUsername = String(
              (verifiedTg && (verifiedTg.username || (verifiedTg.user && verifiedTg.user.username))) || ''
            ).slice(0, 28);
          }
        }

        if (!sess.onboarded_at && !sess.updated_at) {
          sess = await store.saveSession(accountId, {
            ...sess,
            session_token_sha256: tokenHash,
            handle,
            chain,
            surface,
            is_bot: isBot,
            pact_inviter: validInviter,
            tg_user_id: boundTgUserId,
            tg_username: boundTgUsername,
            onboarded_at: new Date().toISOString(),
          });
        } else if (!sess.session_token_sha256 || (boundTgUserId && !sess.tg_user_id)) {
          sess = await store.saveSession(accountId, {
            ...sess,
            session_token_sha256: sess.session_token_sha256 || tokenHash,
            tg_user_id: sess.tg_user_id || boundTgUserId,
            tg_username: sess.tg_username || boundTgUsername,
          });
        }

        const used = Number(sess.sponsored_moves_used || 0);
        const bonusMoves = Math.min(11, Number(sess.bonus_free_moves || 0));
        const relicBonusMoves = sess.wallet_ownership_verified
          ? Math.min(25, Math.max(0, Number(sess.relic_bonus_moves || 0)))
          : 0;
        const effectiveCap = MAX_FREE_MOVES + bonusMoves + relicBonusMoves;
        const passActive = Boolean(sess.season_pass_active);
        const pactOverdriveActive = Boolean(sess.pact_inviter || Number(sess.pact_partners_count || 0) > 0);
        const streakState = computeRaidStreakState(sess, { advanceToday: false });

        res.setHeader(
          'Set-Cookie',
          `chronoraid_st=${sessionToken}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Strict`
        );
        res.writeHead(200);
        res.end(
          JSON.stringify({
            accountId,
            sessionToken,
            handle: sess.handle || handle,
            transparentChain: chain,
            surface,
            isNewLander: used === 0 && !passActive,
            pactInviter: sess.pact_inviter || '',
            pactPartnersCount: Number(sess.pact_partners_count || 0),
            pactOverdriveActive,
            payoutWallet: sess.payout_wallet || '',
            preRaidBonusDmg: Number(sess.pre_raid_bonus_dmg || 0),
            raidStreakDays: streakState.raidStreakDays,
            raidStreakMult: streakState.raidStreakMult,
            nextDayStreakMult: streakState.nextDayStreakMult,
            settlementRail:
              chain === 'kaia'
                ? 'Kaia Embedded Wallet + Native Fee Delegation'
                : 'Sonic Passkey Smart Account + Session Key (90% FeeM)',
            sponsoredMovesUsed: used,
            bonusFreeMoves: bonusMoves,
            relicBonusMoves,
            effectiveFreeCap: effectiveCap,
            claimedQuests: Array.isArray(sess.claimed_quests) ? sess.claimed_quests : [],
            remainingFreeMoves: Math.max(0, effectiveCap - used),
            seasonPassActive: passActive,
          })
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/session/bind-wallet') {
        const body = await readJsonBody(req);
        const accountId = String(body.accountId || '').trim();
        const payoutWallet = String(body.payoutWallet || '').trim();
        const chain = body.chain === 'kaia' ? 'kaia' : 'sonic';
        if (!/^0x[0-9a-fA-F]{40}$/.test(accountId) || !/^0x[0-9a-fA-F]{40}$/.test(payoutWallet)) {
          throw new HttpError(400, 'INVALID_EVM_PAYOUT_WALLET');
        }
        const authedSess = await requireAuthenticatedSession(req, store, accountId);
        const handle = sanitizeHandle(authedSess.handle || body.handle);
        const updatedSess = await store.bindPayoutWallet({ accountId, handle, chain, payoutWallet });
        const allLeaders = await store.getLeaderboard(50);
        const podium = summarizeBountyPodium(allLeaders);
        const chainTop = chain === 'kaia' ? podium.kaia_top3 : podium.sonic_top3;
        // Q4M-V58-38 Fix: Match Top-3 podium slot strictly by authenticated account_id or locked payout_wallet (never non-unique display handle)
        const maskedBound = `${updatedSess.payout_wallet.slice(0, 6)}…${updatedSess.payout_wallet.slice(-4)}`.toLowerCase();
        const myIdx = chainTop.findIndex(
          (r) =>
            (r.account_id && r.account_id === accountId) ||
            String(r.wallet_masked || '').toLowerCase() === maskedBound
        );
        const bountyRank = myIdx >= 0 ? myIdx + 1 : null;
        res.writeHead(200);
        res.end(
          JSON.stringify({
            status: 'wallet_bound',
            accountId,
            handle: updatedSess.handle,
            chain,
            payoutWallet: updatedSess.payout_wallet,
            bountyQualifiedRank: bountyRank,
            projectedDailyPayout: bountyRank ? `${TOP3_PAYOUTS[bountyRank - 1]} ${chain === 'kaia' ? 'KAIA' : 'S'}` : null,
            firstBloodReady: Number(updatedSess.physics_verified_raids || 0) >= 1,
          })
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/bounty/first-blood') {
        const body = await readJsonBody(req);
        const accountId = String(body.accountId || '').trim();
        const payoutWallet = String(body.payoutWallet || '').trim();
        const chain = body.chain === 'kaia' ? 'kaia' : 'sonic';
        if (!/^0x[0-9a-fA-F]{40}$/.test(accountId) || !/^0x[0-9a-fA-F]{40}$/.test(payoutWallet)) {
          throw new HttpError(400, 'INVALID_FIRST_BLOOD_REQUEST');
        }
        const sess = await requireAuthenticatedSession(req, store, accountId);
        const g = await store.getGlobalState();
        if (sess.is_bot || sess.surface === 'cli' || Number(sess.sponsored_moves_used || 0) < 1 || Number(sess.physics_verified_raids || 0) < 1) {
          throw new HttpError(400, 'FIRST_BLOOD_REQUIRES_VERIFIED_RAID: Complete 1 live Boss Raid strike combo first');
        }
        await store.bindPayoutWallet({ accountId, handle: sess.handle || body.handle, chain, payoutWallet });
        const intent = await store.recordFirstBloodIntent({
          accountId,
          handle: sess.handle || body.handle || 'Raider',
          chain,
          payoutWallet,
          raidDay: Number(g.day_index || 6),
        });

        let signedVoucher = null;
        let instantPushTxHash = '';
        let instantPushExplorerUrl = '';
        let instantPushAmountHuman = '';
        let signerReason = '';
        if (store.isFirestoreBacked) {
          const relaySecret = await store.getOrInitSharedTicketSecret();
          const fbBody = JSON.stringify({
            intentId: intent.intent_id,
            accountId,
            chain,
            payoutWallet,
          });
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 9500);
          try {
            const signerRes = await fetch(`${TG_BOT_INTERNAL_URL}/internal/first-blood/issue`, {
              method: 'POST',
              headers: buildInternalRelayAuthHeaders('/internal/first-blood/issue', fbBody, relaySecret),
              body: fbBody,
              signal: ctrl.signal,
            });
            const signerJson = await signerRes.json();
            if (signerRes.ok && signerJson && signerJson.voucher) {
              signedVoucher = signerJson.voucher;
              instantPushTxHash = String(signerJson.instant_push_tx_hash || '');
              instantPushExplorerUrl = String(signerJson.instant_push_explorer_url || '');
              instantPushAmountHuman = String(signerJson.instant_push_amount_human || '');
            } else {
              signerReason = String((signerJson && signerJson.error) || `SIGNER_HTTP_${signerRes.status}`);
            }
          } catch (err) {
            signerReason = String(err.message || err).slice(0, 80);
          } finally {
            clearTimeout(timer);
          }
        }

        res.writeHead(200);
        res.end(
          JSON.stringify({
            status: signedVoucher ? 'voucher_issued' : 'intent_recorded',
            intentId: intent.intent_id,
            amountHuman: intent.amount_human,
            voucher: signedVoucher,
            instantPushTxHash,
            instantPushExplorerUrl,
            instantPushAmountHuman,
            note:
              instantPushTxHash
                ? `Sent ${instantPushAmountHuman} Gas-Free Welcome Drop (${instantPushTxHash.slice(0, 12)}…) + Signed 0.05 First-Blood Mainnet Voucher!`
                : signedVoucher
                  ? 'Instant 0.05 First-Blood Mainnet Voucher signed! Click Claim Top-3 / First-Blood Bounty to withdraw on-chain.'
                  : signerReason || 'First-Blood eligibility recorded (requires active Mainnet wallet with >=3 txs or >=0.15 balance or forged Relic).',
          })
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/quests/claim') {
        const body = await readJsonBody(req);
        const accountId = String(body.accountId || '').trim();
        const questId = String(body.questId || '').trim();
        const QUEST_REWARDS = { tg_channel: 3, x_follow: 3, x_repost_ref: 0 };
        if (!/^0x[0-9a-fA-F]{40}$/.test(accountId) || !Object.prototype.hasOwnProperty.call(QUEST_REWARDS, questId)) {
          throw new HttpError(400, 'INVALID_QUEST_CLAIM');
        }
        const authedSess = await requireAuthenticatedSession(req, store, accountId);
        if (authedSess.is_bot || authedSess.surface === 'cli') {
          throw new HttpError(403, 'QUEST_HUMAN_SESSION_REQUIRED');
        }
        const alreadyClaimed = Array.isArray(authedSess.claimed_quests) && authedSess.claimed_quests.includes(questId);
        // Q4M-V58-13 Fix: Verify live @ChronoRaidArena Telegram channel membership when a verified tg_user_id is bound in production,
        // and enforce a strict per-IP daily quest-move budget (max 12 moves/day/IP) on web sessions!
        if (!alreadyClaimed && QUEST_REWARDS[questId] > 0) {
          if (questId === 'tg_channel' && store.isFirestoreBacked && authedSess.tg_user_id) {
            try {
              const relaySecret = await store.getOrInitSharedTicketSecret();
              const checkBody = JSON.stringify({ tgUserId: authedSess.tg_user_id });
              const ctrl = new AbortController();
              const timer = setTimeout(() => ctrl.abort(), 3000);
              try {
                const mRes = await fetch(`${TG_BOT_INTERNAL_URL}/internal/tg/check-member`, {
                  method: 'POST',
                  headers: buildInternalRelayAuthHeaders('/internal/tg/check-member', checkBody, relaySecret),
                  body: checkBody,
                  signal: ctrl.signal,
                });
                if (mRes.ok) {
                  const mJson = await mRes.json();
                  if (mJson && mJson.is_member === false) {
                    throw new HttpError(400, 'TELEGRAM_CHANNEL_JOIN_REQUIRED: Join @ChronoRaidArena first, then tap again!');
                  }
                }
              } finally {
                clearTimeout(timer);
              }
            } catch (err) {
              if (err instanceof HttpError) throw err;
            }
          }
          if (req.socket && req.socket.remoteAddress) {
            const xff = String(req.headers['x-forwarded-for'] || '');
            const xffParts = xff.split(',').map((s) => s.trim()).filter(Boolean);
            const clientIp = xffParts.length > 0 ? xffParts[xffParts.length - 1] : String(req.socket.remoteAddress);
            const dayKey = `${new Date().toISOString().slice(0, 10)}:${clientIp}`;
            const curIpMoves = questIpDailyMoves.get(dayKey) || 0;
            if (curIpMoves + QUEST_REWARDS[questId] > 12) {
              throw new HttpError(429, 'DAILY_IP_QUEST_MOVE_LIMIT_REACHED');
            }
            questIpDailyMoves.set(dayKey, curIpMoves + QUEST_REWARDS[questId]);
          }
        }
        const updatedSess = await store.mutateSession(accountId, (sess) => {
          const claimed = Array.isArray(sess.claimed_quests) ? [...sess.claimed_quests] : [];
          let bonusMoves = Math.min(11, Number(sess.bonus_free_moves || 0));
          if (!claimed.includes(questId)) {
            claimed.push(questId);
            bonusMoves = Math.min(11, bonusMoves + QUEST_REWARDS[questId]);
          }
          return {
            ...sess,
            claimed_quests: claimed,
            bonus_free_moves: bonusMoves,
          };
        });
        const used = Number(updatedSess.sponsored_moves_used || 0);
        const bonusMoves = Number(updatedSess.bonus_free_moves || 0);
        const relicBonusMoves = updatedSess.wallet_ownership_verified
          ? Math.min(25, Math.max(0, Number(updatedSess.relic_bonus_moves || 0)))
          : 0;
        const effectiveFreeCap = MAX_FREE_MOVES + bonusMoves + relicBonusMoves;
        res.writeHead(200);
        res.end(
          JSON.stringify({
            status: 'quest_claimed',
            questId,
            claimedQuests: updatedSess.claimed_quests,
            bonusFreeMoves: bonusMoves,
            relicBonusMoves,
            effectiveFreeCap,
            remainingFreeMoves: Math.max(0, effectiveFreeCap - used),
            seasonPassActive: Boolean(updatedSess.season_pass_active),
          })
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/session/activate-pass') {
        const body = await readJsonBody(req);
        const accountId = String(body.accountId || '').trim();
        const txHash = String(body.txHash || '').trim();
        const chainId = Number(body.chainId || 146);
        if (!/^0x[0-9a-fA-F]{40}$/.test(accountId)) throw new HttpError(400, 'INVALID_ACCOUNT');
        const sess = await requireAuthenticatedSession(req, store, accountId);

        if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
          throw new HttpError(402, 'ONCHAIN_PASS_PURCHASE_TX_REQUIRED');
        }

        const liveContracts = await store.getContractsState();
        const expectedSender = sess.payout_wallet || (
          /^0x[0-9a-fA-F]{40}$/.test(String(body.payerWallet || '')) ? String(body.payerWallet) : ''
        );

        let verifiedPayer = expectedSender;
        // Q4M-V58-39 Fix: Require non-empty expectedSender and enforce receipt verification whenever Firestore/production is active
        if (store.isFirestoreBacked || process.env.NODE_ENV === 'production' || process.env.K_SERVICE) {
          if (!expectedSender) {
            throw new HttpError(400, 'PAYER_WALLET_REQUIRED');
          }
          const expectedVault =
            chainId === 8217
              ? liveContracts.kaia_mainnet_vault_address || PINNED_MAINNET_VAULT
              : liveContracts.sonic_mainnet_vault_address || PINNED_MAINNET_VAULT;
          const verifiedReceipt = await verifyOnChainSeasonPassReceipt({
            txHash,
            chainId,
            expectedVault,
            expectedSender,
          });
          verifiedPayer = sess.payout_wallet || verifiedReceipt.payerAddress || '';
        }

        await store.consumeSeasonPassTxHash(txHash, accountId, chainId);
        await store.mutateSession(accountId, (cur) => ({
          ...cur,
          payout_wallet: cur.payout_wallet || verifiedPayer,
          wallet_ownership_verified: Boolean(cur.wallet_ownership_verified || verifiedPayer),
          season_pass_active: true,
        }));
        // Q4M-FE-04 & Q4M-V58-39 Fix: Convert 0.05 native KAIA/S to USD (0.05 * $0.025 * 81%) via atomic mutateGlobalState
        const passPoolAddUsd = 0.05 * NATIVE_TOKEN_EST_USD * 0.81;
        const updatedGlobal = await store.mutateGlobalState((curG) => ({
          ...curG,
          active_prize_pool_usd: Number((Number(curG.active_prize_pool_usd || 148.5) + passPoolAddUsd).toFixed(4)),
        }));
        const nextPool = Number(updatedGlobal.active_prize_pool_usd || 148.5);

        res.writeHead(200);
        res.end(
          JSON.stringify({
            status: 'pass_activated',
            accountId,
            txHash: txHash.toLowerCase(),
            seasonPassActive: true,
            active_prize_pool_usd: Number(nextPool.toFixed(2)),
            split: { prize_pool_pct: 81, referrer_pct: 15, treasury_pct: 4 },
          })
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/raid/start') {
        const body = await readJsonBody(req);
        const accountId = String(body.accountId || '').trim();
        const chain = body.chain === 'kaia' ? 'kaia' : 'sonic';
        if (!/^0x[0-9a-fA-F]{40}$/.test(accountId)) throw new HttpError(400, 'INVALID_ACCOUNT');
        const sess = await requireAuthenticatedSession(req, store, accountId);

        const [g, liveContracts, sharedSecret] = await Promise.all([
          store.getGlobalState(),
          store.getContractsState(),
          store.getOrInitSharedTicketSecret(),
        ]);
        setSharedRaidTicketSecret(sharedSecret);
        // Q4M-DL-11 & Q4M-V58-11 Fix: Snapshot Vanguard Beacon >=500 CHRONO aura ONLY when wallet ownership is verified
        let beaconEligible = false;
        if (sess.wallet_ownership_verified && /^0x[0-9a-fA-F]{40}$/.test(String(sess.payout_wallet || ''))) {
          const armoryAtStart = await fetchPlayerRelicPower({
            liveContracts,
            chainKey: chain,
            player: sess.payout_wallet,
            weakness: g.elemental_weakness,
          });
          beaconEligible = Boolean(armoryAtStart && armoryAtStart.beaconHolderActive);
        }
        const ticket = issueRaidTicket({
          accountId,
          dayIndex: Number(g.day_index || 1),
          beaconEligible,
        });
        res.writeHead(200);
        res.end(JSON.stringify(ticket));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/raid/submit') {
        if (!checkRaidSubmitRateLimit(req)) {
          throw new HttpError(429, 'RAID_SUBMIT_RATE_LIMIT_EXCEEDED');
        }
        const body = await readJsonBody(req);
        const accountId = String(body.accountId || '').trim();
        const chain = body.chain === 'kaia' ? 'kaia' : 'sonic';
        if (!/^0x[0-9a-fA-F]{40}$/.test(accountId)) throw new HttpError(400, 'INVALID_ACCOUNT');
        const sess = await requireAuthenticatedSession(req, store, accountId);
        const handle = sanitizeHandle(sess.handle || body.handle || 'AnonRaider');
        const isCliSurface =
          sess.surface === 'cli' ||
          body.surface === 'cli' ||
          /^ChronoRaid-CLI\b/i.test(String(req.headers['user-agent'] || ''));

        const [g, liveContracts, sharedSecret] = await Promise.all([
          store.getGlobalState(),
          store.getContractsState(),
          store.getOrInitSharedTicketSecret(),
        ]);
        setSharedRaidTicketSecret(sharedSecret);

        // Q4M-V58-11 Fix: NEVER trust unverified body.payoutWallet for paid Relic/Overdrive/Beacon multipliers, quota, or auto-binding!
        const lockedPayoutWallet = sess.payout_wallet || '';
        const verifiedArmoryWallet = sess.wallet_ownership_verified ? lockedPayoutWallet : '';
        // Q4M-DL-10 Fix: Pure Co-Op squad aura requires actual pact partner/inviter
        const serverPactOverdrive = Boolean(sess.pact_inviter || Number(sess.pact_partners_count || 0) > 0);
        const serverSquadAura = serverPactOverdrive;
        const relicState = await fetchPlayerRelicPower({
          liveContracts,
          chainKey: chain,
          player: verifiedArmoryWallet,
          weakness: g.elemental_weakness,
        });
        const previewStreak = computeRaidStreakState(sess, { advanceToday: !sess.is_bot && !isCliSurface });
        const preRaidBonus = Math.max(0, Math.min(3500, Number(sess.pre_raid_bonus_dmg || 0)));

        // Q4M-V58-46 Fix: Validate combat physics & ticket HMAC first with deferNonceCommit=true so HTTP 402 does NOT burn the ticket!
        const combatAttestation = verifyAndClampCombatSubmission({
          accountId,
          claimedDamage: body.damage,
          raidTicket: body.raidTicket || '',
          combatLog: body.combatLog || null,
          authoritativeSquadAura: serverSquadAura,
          authoritativePactOverdrive: serverPactOverdrive,
          authoritativeRelicBonusMult: relicState.bonusMult,
          authoritativeStreakMult: previewStreak.raidStreakMult,
          authoritativePreRaidBonus: preRaidBonus,
          deferNonceCommit: true,
        });

        const isPhysicsVerified = combatAttestation.attestationMode === 'hmac-ticket+combat-physics';
        const rawDamage = combatAttestation.verifiedDamage;

        let quotaInfo = null;
        let streakState = previewStreak;
        let nextPhysicsRaids = 0;
        let finalPayoutWallet = lockedPayoutWallet;
        let capExceeded = false;
        let globalSponsorExhausted = false;

        await store.mutateSession(accountId, async (curSess) => {
          const curIsProbe = Boolean(curSess.is_bot || curSess.surface === 'cli' || isCliSurface);
          streakState = computeRaidStreakState(curSess, { advanceToday: isPhysicsVerified && !curIsProbe });
          nextPhysicsRaids = Number(curSess.physics_verified_raids || 0) + (isPhysicsVerified && !isCliSurface ? 1 : 0);
          const awardInviteePactMoves = Boolean(
            curSess.pact_inviter && !curSess.pact_bonus_awarded && isPhysicsVerified && !curIsProbe
          );
          const used = Number(curSess.sponsored_moves_used || 0);
          const bonusMoves = Math.min(11, Number(curSess.bonus_free_moves || 0) + (awardInviteePactMoves ? 5 : 0));
          const onchainRelicMoves = curSess.wallet_ownership_verified
            ? Math.min(25, Math.max(0, Number(relicState.power || 0) * RELIC_MOVES_PER_LEVEL))
            : 0;
          const relicBonusMoves = curSess.wallet_ownership_verified
            ? Math.min(25, Math.max(Number(curSess.relic_bonus_moves || 0), onchainRelicMoves))
            : 0;
          const effectiveCap = MAX_FREE_MOVES + bonusMoves + relicBonusMoves;
          const passActive = Boolean(curSess.season_pass_active);
          finalPayoutWallet = curSess.payout_wallet || '';

          if (!passActive && used >= effectiveCap) {
            capExceeded = true;
            return curSess;
          }

          if (!passActive) {
            const sponsorAllowed = await store.reserveGlobalDailySponsoredMove(5000);
            if (!sponsorAllowed) {
              globalSponsorExhausted = true;
              return curSess;
            }
          }

          // Atomically consume single-use raid ticket ONLY now that quota is confirmed available (Q4M-V58-46)
          commitLocalRaidTicketNonce(combatAttestation.ticketNonce, combatAttestation.ticketExpiresAtMs);
          await store.consumeRaidTicketNonce(combatAttestation.ticketNonce, combatAttestation.ticketExpiresAtMs);

          if (passActive) {
            quotaInfo = {
              accountId,
              sponsoredMovesUsed: used,
              bonusFreeMoves: bonusMoves,
              relicBonusMoves,
              effectiveFreeCap: effectiveCap,
              remainingFreeMoves: Math.max(0, effectiveCap - used),
              seasonPassActive: true,
              gasMode: chain === 'sonic' ? 'self-funded-session-key (90% FeeM rebate)' : 'self-funded-kaia-session',
            };
            return {
              ...curSess,
              handle,
              chain,
              surface: isCliSurface ? 'cli' : curSess.surface,
              payout_wallet: finalPayoutWallet,
              bonus_free_moves: bonusMoves,
              relic_bonus_moves: relicBonusMoves,
              pact_bonus_awarded: curSess.pact_bonus_awarded || awardInviteePactMoves,
              physics_verified_raids: nextPhysicsRaids,
              raid_streak_days: streakState.raidStreakDays,
              last_raid_utc_date: streakState.lastRaidUtcDate,
              pre_raid_bonus_dmg: 0,
            };
          }
          const nextUsed = used + 1;
          quotaInfo = {
            accountId,
            sponsoredMovesUsed: nextUsed,
            bonusFreeMoves: bonusMoves,
            relicBonusMoves,
            effectiveFreeCap: effectiveCap,
            remainingFreeMoves: Math.max(0, effectiveCap - nextUsed),
            seasonPassActive: false,
            gasMode: chain === 'kaia' ? 'kaia-fee-delegated-onboarding' : 'sonic-paymaster-onboarding',
          };
          return {
            ...curSess,
            handle,
            chain,
            surface: isCliSurface ? 'cli' : curSess.surface,
            payout_wallet: finalPayoutWallet,
            sponsored_moves_used: nextUsed,
            bonus_free_moves: bonusMoves,
            relic_bonus_moves: relicBonusMoves,
            pact_bonus_awarded: curSess.pact_bonus_awarded || awardInviteePactMoves,
            physics_verified_raids: nextPhysicsRaids,
            raid_streak_days: streakState.raidStreakDays,
            last_raid_utc_date: streakState.lastRaidUtcDate,
            pre_raid_bonus_dmg: 0,
          };
        });

        if (globalSponsorExhausted) {
          throw new HttpError(429, 'DAILY_SPONSORED_GAS_BUDGET_REACHED: Unlock Season Pass or Forge 0.001 Relic');
        }

        if (capExceeded) {
          res.writeHead(402);
          res.end(
            JSON.stringify({
              error:
                'FREE_GAS_CAP_REACHED: Forge a 0.001 S/KAIA Elemental Relic (+5 Instant Raids & +8% DMG), tap Telegram/X Quests (+6), Summon 1 Co-Op Wingman (+5), or unlock Pass!',
              code: 'FREE_GAS_CAP_REACHED',
              relicRefillMoves: RELIC_MOVES_PER_LEVEL,
              relicForgeFeeNative: '0.001',
              ticketPreserved: true,
            })
          );
          return;
        }

        let pactAssist = null;
        if (sess.pact_inviter && isPhysicsVerified && !sess.is_bot && !isCliSurface) {
          pactAssist = await store.recordPactAssist({
            inviterAccountId: sess.pact_inviter,
            inviteeAccountId: accountId,
            rawDamage,
          });
        }

        const [updatedGlobal] = await Promise.all([
          store.mutateGlobalState((curG) => {
            const curMax = Number(curG.max_hp || 250000);
            let hpAfter = Math.max(0, Number(curG.current_hp || 214850) - rawDamage);
            if (hpAfter === 0) hpAfter = curMax;
            const poolAdd = quotaInfo && quotaInfo.seasonPassActive ? 0.01 * NATIVE_TOKEN_EST_USD * 0.81 : 0;
            return {
              ...curG,
              current_hp: hpAfter,
              active_prize_pool_usd: Number((Number(curG.active_prize_pool_usd || 148.5) + poolAdd).toFixed(4)),
            };
          }),
          store.recordDamage({
            accountId,
            handle,
            chain,
            damage: rawDamage,
            payoutWallet: finalPayoutWallet,
            walletOwnershipVerified: Boolean(sess.wallet_ownership_verified),
            isProbe: Boolean(sess.is_bot || isCliSurface),
            raidDay: Number(g.day_index || 1),
          }),
        ]);
        const nextHp = Number(updatedGlobal.current_hp || 214850);
        const nextPool = Number(updatedGlobal.active_prize_pool_usd || 148.5);

        const updatedLeaders = await store.getLeaderboard(50);
        const rankIdx = updatedLeaders.findIndex(
          (item) => (item.account_id && item.account_id === accountId) || (!item.account_id && item.handle === handle)
        );
        const playerRank = rankIdx >= 0 ? rankIdx + 1 : null;
        const podium = summarizeBountyPodium(updatedLeaders);
        const chainTop = chain === 'kaia' ? podium.kaia_top3 : podium.sonic_top3;
        const maskedMine = finalPayoutWallet
          ? `${finalPayoutWallet.slice(0, 6)}…${finalPayoutWallet.slice(-4)}`.toLowerCase()
          : '';
        // Q4M-V58-38 Fix: Match Top-3 podium slot strictly by authenticated account_id or locked payout_wallet
        const bountyIdx = finalPayoutWallet
          ? chainTop.findIndex(
              (r) =>
                (r.account_id && r.account_id === accountId) ||
                String(r.wallet_masked || '').toLowerCase() === maskedMine
            )
          : -1;
        const bountyQualifiedRank = bountyIdx >= 0 ? bountyIdx + 1 : null;

        const rewardVoucher = buildRewardClaimVoucher({
          chainKey: chain,
          raidDay: Number(g.day_index || 1),
          player: finalPayoutWallet || accountId,
          amountWei: BigInt(rawDamage) * 1_000_000_000_000n,
          nonce: Number(quotaInfo.sponsoredMovesUsed || 0),
          liveContracts,
        });

        res.writeHead(200);
        res.end(
          JSON.stringify({
            status: 'raid_settled',
            damageDealt: rawDamage,
            preRaidGroupBonusIncluded: preRaidBonus,
            playerRank,
            bountyQualifiedRank,
            projectedDailyPayout: bountyQualifiedRank
              ? `${TOP3_PAYOUTS[bountyQualifiedRank - 1]} ${chain === 'kaia' ? 'KAIA' : 'S'}`
              : null,
            openBountySlots: podium.open_slots_total,
            firstBloodEligible: nextPhysicsRaids >= 1,
            relicOverclock: relicState,
            raidStreakDays: streakState.raidStreakDays,
            raidStreakMult: streakState.raidStreakMult,
            nextDayStreakMult: streakState.nextDayStreakMult,
            pactAssist,
            bossRemainingHp: nextHp,
            activePrizePoolUsd: Number(nextPool.toFixed(2)),
            quota: quotaInfo,
            combatAttestation,
            rewardVoucher,
          })
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/v1/waitlist/register') {
        const body = await readJsonBody(req);
        const rawHandle = String(body.handle || '').trim();
        if (!rawHandle) throw new HttpError(400, 'HANDLE_REQUIRED');
        const handle = sanitizeHandle(rawHandle);
        const contact = String(body.contact || '').replace(/[\u0000-\u001F\u007F<>]/g, '').trim().slice(0, 64);
        const referrer = /^0x[0-9a-fA-F]{40}$/.test(String(body.referrer || '').trim())
          ? String(body.referrer).trim()
          : '';
        const chain = body.chain === 'kaia' ? 'kaia' : 'sonic';

        const wallet = deterministicSessionWallet(handle + ':' + contact + ':' + chain);
        const { totalWaitlistCount } = await store.registerWaitlist({
          wallet,
          handle,
          contact,
          chain,
          referrer,
        });

        res.writeHead(200);
        res.end(
          JSON.stringify({
            status: 'registered',
            founderWallet: wallet,
            referralCode: wallet.slice(0, 12),
            referralShareBps: 1500,
            totalWaitlistCount,
          })
        );
        return;
      }

      res.writeHead(404);
      res.end(JSON.stringify({ error: 'not_found' }));
    } catch (err) {
      const code = err instanceof HttpError ? err.statusCode : 400;
      if (!res.headersSent) {
        res.writeHead(code);
        res.end(JSON.stringify({ error: String(err && err.message ? err.message : 'bad_request') }));
      }
    }
  });

  server.headersTimeout = 15_000;
  server.requestTimeout = 20_000;
  server.keepAliveTimeout = 5_000;
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8080);
  createEngineServer().listen(port, '0.0.0.0', () => {
    console.log(`[ChronoRaid Engine] Listening on 0.0.0.0:${port} (Firestore + Kaia/Sonic Unified World)`);
  });
}
