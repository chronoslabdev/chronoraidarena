/**
 * ChronoRaid Arena — Hardened Server-Side 90-Second Combat Anti-Cheat Engine (v043).
 *
 * Remediates Qwen 4Max findings Q4M-SC-01, Q4M-SC-07, Q4M-SC-08, Q4M-SC-09, Q4M-SC-10, Q4M-SC-26:
 *   1. Fail-closed mandatory attestation: BOTH a valid HMAC-SHA256 `raidTicket` AND a non-empty
 *      `combatLog` are strictly required (legacy unverified fallback removed).
 *   2. Strict `Number.isFinite` validation across every numeric input (blocks NaN/Infinity poisoning).
 *   3. Strict skill allowlist, monotonic timestamps, per-strike minimum human spacing (>=40ms consecutive,
 *      >=55ms average), and wall-clock elapsed-time binding against the ticket's `issuedAtMs`.
 *   4. Timestamp-TTL ticket nonce consumption AFTER full validation succeeds (never evicts unexpired
 *      tickets; supports shared multi-replica HMAC key & external atomic store replay check).
 */

import crypto from 'node:crypto';

let activeTicketSecret =
  process.env.RAID_TICKET_HMAC_SECRET ||
  crypto.createHash('sha256').update(`chronoraid-ticket-v043:${process.env.GOOGLE_CLOUD_PROJECT || 'local-dev'}`).digest('hex');

export function setSharedRaidTicketSecret(secretHex) {
  if (typeof secretHex === 'string' && secretHex.length >= 32) {
    activeTicketSecret = secretHex;
  }
}

const SKILL_BASE_DAMAGE = Object.freeze({
  lightning: 860,
  blade: 510,
  nova: 1050,
});

const MAX_RAID_DAMAGE = 9500;
const ABSOLUTE_MAX_RAID_DAMAGE = 19500;
const MIN_RAID_DAMAGE = 100;
const MAX_TICKET_AGE_MS = 120_000;
const MIN_CONSECUTIVE_TAP_MS = 40;
const MIN_AVG_TAP_INTERVAL_MS = 55;
const MAX_CLOCK_SKEW_MS = 1500;
const MAX_ACTIVE_LIVE_TICKETS = 25_000;

// Map<ticketNonce, expiresAtMs> — evicts ONLY expired entries (never insertion-order eviction!)
const consumedTicketExpiries = new Map();

function purgeExpiredTickets(nowMs) {
  for (const [nonce, expMs] of consumedTicketExpiries.entries()) {
    if (expMs <= nowMs) {
      consumedTicketExpiries.delete(nonce);
    }
  }
}

export function issueRaidTicket({ accountId, dayIndex = 1, beaconEligible = false, nowMs = Date.now() }) {
  if (typeof accountId !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(accountId)) {
    throw new Error('ANTI_CHEAT_INVALID_ACCOUNT');
  }
  const safeDay = Number.isInteger(Number(dayIndex)) ? Number(dayIndex) : 1;
  const beaconFlag = beaconEligible ? '1' : '0';
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = `${accountId.toLowerCase()}:${safeDay}:${nowMs}:${nonce}:${beaconFlag}`;
  const sig = crypto.createHmac('sha256', activeTicketSecret).update(payload).digest('hex').slice(0, 32);
  return {
    raidTicket: `${payload}:${sig}`,
    ticketNonce: nonce,
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + MAX_TICKET_AGE_MS,
    beaconSnapshotted: Boolean(beaconEligible),
    maxDurationSeconds: 90,
  };
}

export function commitLocalRaidTicketNonce(tNonce, expiryMs, nowMs = Date.now()) {
  purgeExpiredTickets(nowMs);
  if (consumedTicketExpiries.has(tNonce)) {
    throw new Error('ANTI_CHEAT_REPLAY_BLOCKED: Raid ticket already settled');
  }
  if (consumedTicketExpiries.size >= MAX_ACTIVE_LIVE_TICKETS) {
    throw new Error('ANTI_CHEAT_TICKET_CAPACITY_EXCEEDED');
  }
  consumedTicketExpiries.set(tNonce, expiryMs);
}

export function verifyAndClampCombatSubmission({
  accountId,
  claimedDamage,
  raidTicket = '',
  combatLog = null,
  authoritativeSquadAura = false,
  authoritativePactOverdrive = false,
  authoritativeRelicBonusMult = 1.0,
  authoritativeStreakMult = 1.0,
  authoritativePreRaidBonus = 0,
  deferNonceCommit = false,
  nowMs = Date.now(),
}) {
  if (typeof accountId !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(accountId)) {
    throw new Error('ANTI_CHEAT_INVALID_ACCOUNT');
  }

  const rawClaimed = Number(claimedDamage);
  const rawRelicMult = Number(authoritativeRelicBonusMult ?? 1.0);
  const rawStreakMult = Number(authoritativeStreakMult ?? 1.0);
  const rawPreBonus = Number(authoritativePreRaidBonus ?? 0);
  if (
    !Number.isFinite(rawClaimed) ||
    !Number.isFinite(rawRelicMult) ||
    !Number.isFinite(rawStreakMult) ||
    !Number.isFinite(rawPreBonus) ||
    !Number.isFinite(nowMs)
  ) {
    throw new Error('ANTI_CHEAT_NON_FINITE_INPUT');
  }

  // 1. Mandatory HMAC-SHA256 Raid Ticket Validation (fail-closed: Q4M-SC-01, Q4M-DL-11)
  if (typeof raidTicket !== 'string' || !raidTicket) {
    throw new Error('ANTI_CHEAT_MISSING_RAID_TICKET');
  }
  const parts = raidTicket.split(':');
  if (parts.length !== 5 && parts.length !== 6) {
    throw new Error('ANTI_CHEAT_INVALID_TICKET_FORMAT');
  }
  const tAccount = parts[0];
  const tDay = parts[1];
  const tIssuedStr = parts[2];
  const tNonce = parts[3];
  const tBeaconFlag = parts.length === 6 ? parts[4] : '1';
  const tSig = parts.length === 6 ? parts[5] : parts[4];
  if (!/^[0-9a-f]{16,32}$/.test(tNonce) || (tBeaconFlag !== '0' && tBeaconFlag !== '1')) {
    throw new Error('ANTI_CHEAT_INVALID_TICKET_NONCE');
  }
  const issuedMs = Number(tIssuedStr);
  if (!Number.isFinite(issuedMs)) {
    throw new Error('ANTI_CHEAT_INVALID_TICKET_TIMESTAMP');
  }
  const expectedPayload =
    parts.length === 6 ? `${tAccount}:${tDay}:${tIssuedStr}:${tNonce}:${tBeaconFlag}` : `${tAccount}:${tDay}:${tIssuedStr}:${tNonce}`;
  const expectedSig = crypto
    .createHmac('sha256', activeTicketSecret)
    .update(expectedPayload)
    .digest('hex')
    .slice(0, 32);

  const sigBufA = Buffer.from(tSig, 'utf8');
  const sigBufB = Buffer.from(expectedSig, 'utf8');
  if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB) || tAccount !== accountId.toLowerCase()) {
    throw new Error('ANTI_CHEAT_INVALID_TICKET_SIGNATURE');
  }

  const elapsedSinceIssueMs = nowMs - issuedMs;
  if (elapsedSinceIssueMs < -MAX_CLOCK_SKEW_MS || elapsedSinceIssueMs > MAX_TICKET_AGE_MS) {
    throw new Error('ANTI_CHEAT_RAID_WINDOW_EXPIRED');
  }

  purgeExpiredTickets(nowMs);
  if (consumedTicketExpiries.has(tNonce)) {
    throw new Error('ANTI_CHEAT_REPLAY_BLOCKED: Raid ticket already settled');
  }
  if (consumedTicketExpiries.size >= MAX_ACTIVE_LIVE_TICKETS) {
    throw new Error('ANTI_CHEAT_TICKET_CAPACITY_EXCEEDED');
  }

  // 2. Mandatory Combat Physics Log Validation BEFORE consuming ticket (Q4M-SC-01, Q4M-SC-10, Q4M-SC-26)
  if (!Array.isArray(combatLog) || combatLog.length === 0) {
    throw new Error('ANTI_CHEAT_MISSING_COMBAT_LOG');
  }
  if (combatLog.length > 260) {
    throw new Error('ANTI_CHEAT_EXCESSIVE_STRIKE_COUNT');
  }

  // Q4M-DL-09 & Q4M-DL-11 Fix: Strip +10% Beacon bonus if not snapshotted at ticket issue, and fold streak + preRaidBonus BEFORE final absolute ceiling clamp
  const adjustedRelicMult = tBeaconFlag === '0' && rawRelicMult >= 1.1 ? Math.max(1.0, rawRelicMult - 0.1) : rawRelicMult;
  const safeRelicMult = Math.max(1.0, Math.min(1.75, adjustedRelicMult));
  const safeStreakMult = Math.max(1.0, Math.min(2.0, rawStreakMult));
  const safePreBonus = Math.max(0, Math.min(3500, Math.floor(rawPreBonus)));
  const baseRollCeil = authoritativePactOverdrive ? 1.56 : authoritativeSquadAura ? 1.45 : 1.16;

  let combo = 1.0;
  let maxTheoreticalDamage = 0;
  let prevT = -1;

  for (let i = 0; i < combatLog.length; i++) {
    const ev = combatLog[i];
    if (!ev || typeof ev !== 'object') {
      throw new Error('ANTI_CHEAT_INVALID_STRIKE_ENTRY');
    }
    if (!Object.prototype.hasOwnProperty.call(SKILL_BASE_DAMAGE, ev.skill)) {
      throw new Error('ANTI_CHEAT_INVALID_SKILL');
    }
    const tMs = Number(ev.tMs);
    if (!Number.isFinite(tMs) || tMs < 0 || tMs > 95_000) {
      throw new Error('ANTI_CHEAT_OUT_OF_BOUNDS_TIMESTAMP');
    }
    if (tMs > elapsedSinceIssueMs + MAX_CLOCK_SKEW_MS) {
      throw new Error('ANTI_CHEAT_FUTURE_STRIKE_TIMESTAMP');
    }
    if (prevT >= 0) {
      if (tMs < prevT) {
        throw new Error('ANTI_CHEAT_NON_MONOTONIC_TIMESTAMPS');
      }
      if (tMs - prevT < MIN_CONSECUTIVE_TAP_MS) {
        throw new Error('ANTI_CHEAT_SPEEDHACK_MACRO_DETECTED');
      }
    }
    prevT = tMs;

    if (ev.skill === 'blade') {
      combo = Math.min(3.5, combo + 0.3);
    }
    maxTheoreticalDamage += Math.ceil(SKILL_BASE_DAMAGE[ev.skill] * combo * baseRollCeil * safeRelicMult);
  }

  if (combatLog.length >= 3) {
    const firstT = Number(combatLog[0].tMs);
    const lastT = Number(combatLog[combatLog.length - 1].tMs);
    const avgInterval = (lastT - firstT) / (combatLog.length - 1);
    if (!Number.isFinite(avgInterval) || avgInterval < MIN_AVG_TAP_INTERVAL_MS) {
      throw new Error('ANTI_CHEAT_SPEEDHACK_MACRO_DETECTED');
    }
  }

  if (maxTheoreticalDamage < MIN_RAID_DAMAGE || rawClaimed <= 0) {
    throw new Error('ANTI_CHEAT_INSUFFICIENT_VERIFIED_DAMAGE');
  }

  const effectiveMaxRaid = Math.round(MAX_RAID_DAMAGE * safeRelicMult);
  const physicalCeiling = Math.min(effectiveMaxRaid, maxTheoreticalDamage);
  const baseBounded = Math.max(MIN_RAID_DAMAGE, Math.min(physicalCeiling, Math.round(rawClaimed)));
  const totalWithStreakAndPre = Math.round(baseBounded * safeStreakMult) + safePreBonus;
  const bounded = Math.max(MIN_RAID_DAMAGE, Math.min(ABSOLUTE_MAX_RAID_DAMAGE, totalWithStreakAndPre));
  if (!Number.isInteger(bounded)) {
    throw new Error('ANTI_CHEAT_NON_INTEGER_RESULT');
  }

  // 3. Consume single-use ticket ONLY AFTER all checks pass (or defer until session quota check passes: Q4M-V58-46)
  const expiryMs = issuedMs + MAX_TICKET_AGE_MS + 30_000;
  if (!deferNonceCommit) {
    consumedTicketExpiries.set(tNonce, expiryMs);
  }

  return {
    verifiedDamage: bounded,
    ticketNonce: tNonce,
    ticketIssuedAtMs: issuedMs,
    ticketExpiresAtMs: expiryMs,
    attestationMode: 'hmac-ticket+combat-physics',
    strikesVerified: combatLog.length,
  };
}
