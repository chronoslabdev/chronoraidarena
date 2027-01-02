/**
 * Zero-dependency Google Firestore Native persistence layer for Cloud Run.
 *
 * - In Cloud Run (K_SERVICE present or CHRONORAID_ENABLE_FIRESTORE=1), authenticates
 *   keylessly via the GCP Metadata Server and persists state in Firestore Native
 *   (`projects/<PROJECT_ID>/databases/(default)/documents`).
 * - In offline unit tests, uses an identical in-memory backing store with zero network calls.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BOSS_PATH = path.join(__dirname, '..', 'data', 'daily_boss.json');

const GCP_PROJECT = process.env.GOOGLE_CLOUD_PROJECT || 'chronoraid-arena';
const USE_FIRESTORE =
  process.env.CHRONORAID_ENABLE_FIRESTORE === '1' || Boolean(process.env.K_SERVICE);

const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${GCP_PROJECT}/databases/(default)/documents`;

let cachedToken = null;
let cachedTokenExpiryMs = 0;

async function getMetadataAccessToken() {
  const now = Date.now();
  if (cachedToken && now < cachedTokenExpiryMs - 60_000) {
    return cachedToken;
  }
  const res = await fetch(
    'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
    { headers: { 'Metadata-Flavor': 'Google' } }
  );
  if (!res.ok) {
    throw new Error(`METADATA_TOKEN_ERROR_${res.status}`);
  }
  const data = await res.json();
  cachedToken = data.access_token;
  cachedTokenExpiryMs = now + Number(data.expires_in || 3000) * 1000;
  return cachedToken;
}

export function toFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'boolean') {
      fields[k] = { booleanValue: v };
    } else if (typeof v === 'number') {
      if (Number.isInteger(v)) {
        fields[k] = { integerValue: String(v) };
      } else {
        fields[k] = { doubleValue: v };
      }
    } else if (typeof v === 'string') {
      fields[k] = { stringValue: v };
    } else {
      fields[k] = { stringValue: JSON.stringify(v) };
    }
  }
  return { fields };
}

export function fromFirestoreDoc(doc) {
  if (!doc || !doc.fields) return null;
  const out = {};
  for (const [k, val] of Object.entries(doc.fields)) {
    if ('stringValue' in val) out[k] = val.stringValue;
    else if ('integerValue' in val) out[k] = Number(val.integerValue);
    else if ('doubleValue' in val) out[k] = Number(val.doubleValue);
    else if ('booleanValue' in val) out[k] = Boolean(val.booleanValue);
  }
  return out;
}

function safeInt(val, minVal, maxVal, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(minVal, Math.min(maxVal, Math.trunc(n)));
}

function sanitizeStoredHandle(raw) {
  const cleaned = String(raw || '')
    .replace(/[\u0000-\u001F\u007F<>'"`$\\]/g, '')
    .trim()
    .slice(0, 28);
  return cleaned;
}

const activeKeyLocks = new Map();
async function withKeyLock(lockKey, fn) {
  const prev = activeKeyLocks.get(lockKey) || Promise.resolve();
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const chained = prev.then(() => gate);
  activeKeyLocks.set(lockKey, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (activeKeyLocks.get(lockKey) === chained) {
      activeKeyLocks.delete(lockKey);
    }
  }
}

async function fsGetWithMeta(docPath) {
  const token = await getMetadataAccessToken();
  const res = await fetch(`${FIRESTORE_BASE}/${docPath}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return { exists: false, data: null, updateTime: '' };
  if (!res.ok) throw new Error(`FIRESTORE_GET_${res.status}`);
  const rawDoc = await res.json();
  return {
    exists: true,
    data: fromFirestoreDoc(rawDoc),
    updateTime: String(rawDoc.updateTime || ''),
  };
}

async function fsSetWithPrecondition(docPath, obj, { exists = null, updateTime = '' } = {}) {
  const token = await getMetadataAccessToken();
  const qs = new URLSearchParams();
  if (updateTime) {
    qs.set('currentDocument.updateTime', updateTime);
  } else if (exists === false) {
    qs.set('currentDocument.exists', 'false');
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await fetch(`${FIRESTORE_BASE}/${docPath}${suffix}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(toFirestoreFields(obj)),
  });
  if (res.status === 400 || res.status === 409 || res.status === 412) {
    const err = new Error('FIRESTORE_CONCURRENCY_PRECONDITION_FAILED');
    err.isPrecondition = true;
    throw err;
  }
  if (!res.ok) throw new Error(`FIRESTORE_SET_${res.status}`);
  return fromFirestoreDoc(await res.json());
}

async function fsGet(docPath) {
  const token = await getMetadataAccessToken();
  const res = await fetch(`${FIRESTORE_BASE}/${docPath}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`FIRESTORE_GET_${res.status}`);
  return fromFirestoreDoc(await res.json());
}

async function fsSet(docPath, obj) {
  const token = await getMetadataAccessToken();
  const res = await fetch(`${FIRESTORE_BASE}/${docPath}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(toFirestoreFields(obj)),
  });
  if (!res.ok) throw new Error(`FIRESTORE_SET_${res.status}`);
  return fromFirestoreDoc(await res.json());
}

async function fsList(collectionName, maxDocs = 25) {
  const token = await getMetadataAccessToken();
  const out = [];
  let pageToken = '';
  while (out.length < maxDocs) {
    const pageSize = Math.min(250, maxDocs - out.length);
    const qs = new URLSearchParams({ pageSize: String(pageSize) });
    if (pageToken) qs.set('pageToken', pageToken);
    const res = await fetch(`${FIRESTORE_BASE}/${collectionName}?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) break;
    const data = await res.json();
    const batch = (data.documents || []).map(fromFirestoreDoc).filter(Boolean);
    out.push(...batch);
    if (!data.nextPageToken || batch.length === 0) break;
    pageToken = data.nextPageToken;
  }
  return out.slice(0, maxDocs);
}

async function fsQueryDesc(collectionId, orderField, limit = 10) {
  const token = await getMetadataAccessToken();
  const res = await fetch(`${FIRESTORE_BASE}:runQuery`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        orderBy: [{ field: { fieldPath: orderField }, direction: 'DESCENDING' }],
        limit,
      },
    }),
  });
  if (!res.ok) return null;
  const rows = await res.json();
  if (!Array.isArray(rows)) return null;
  return rows
    .map((r) => (r && r.document ? fromFirestoreDoc(r.document) : null))
    .filter(Boolean);
}

function docIdForHandle(handle) {
  return crypto.createHash('sha1').update(String(handle)).digest('hex').slice(0, 24);
}

function docIdForAccount(accountId, handle) {
  const cleanAcct = String(accountId || '').toLowerCase();
  if (/^0x[0-9a-f]{40}$/.test(cleanAcct)) {
    return 'acct_' + cleanAcct.slice(2, 26);
  }
  return docIdForHandle(handle);
}

export function createGameStore({ forceMemory = false } = {}) {
  const useCloud = USE_FIRESTORE && !forceMemory;
  const seedBoss = JSON.parse(fs.readFileSync(DEFAULT_BOSS_PATH, 'utf8'));

  // Memory fallback / cache
  let memGlobal = {
    season_id: seedBoss.season_id,
    day_index: seedBoss.day_index,
    boss_id: seedBoss.boss_id,
    names_json: JSON.stringify(seedBoss.names),
    elemental_weakness: seedBoss.elemental_weakness,
    max_hp: seedBoss.max_hp,
    current_hp: 214_850,
    raid_duration_seconds: seedBoss.raid_duration_seconds,
    active_prize_pool_usd: 148.5,
    waitlist_count: 142,
    generated_by: seedBoss.generated_by,
  };

  const memSessions = new Map();
  const memWaitlist = new Map();
  const memAgentRuns = [];
  const memFirstBloodIntents = new Map();
  const memVouchers = new Map();
  const memConsumedTickets = new Map();
  const memConsumedPassTxs = new Set();
  const memConsumedRelicTxs = new Set();
  const memTgUserBindings = new Map();
  const memDailySponsoredCounts = new Map();
  let memTicketHmacSecret = '';
  const memLeaderboard = new Map([
    ['seoul', { handle: 'Seoul Blade #8217', chain: 'kaia', damage: 14820, referrals: 4 }],
    ['sonic', { handle: 'SonicVortex.s', chain: 'sonic', damage: 13190, referrals: 3 }],
    ['tokyo', { handle: 'Tokyo VoidWalker', chain: 'kaia', damage: 9840, referrals: 2 }],
    ['saigon', { handle: 'SaigonRaider_VN', chain: 'kaia', damage: 8410, referrals: 5 }],
  ]);

  let memGrowthDrop = {
    campaign_theme: 'Season 1 Dual-Chain Boss Raid Bounty',
    posts: {
      en: '⚡ ChronoRaid Arena World Boss is taking heavy Void-Lightning hits! Jump into a 90s raid with 0 gas popups & claim your 15% instant on-chain referral link.',
      ko: '⚡ 크로노레이드 아레나 월드 보스 토벌 진행 중! 가스비 팝업 없이 90초 레이드에 참여하고 15% 실시간 온체인 레퍼럴 보상을 받으세요.',
      ja: '⚡ クロノレイド・アリーナ巨大ボス討伐戦が開催中！ガス代ポップアップ無しで90秒レイドに参戦し、15%即時オンチェーン紹介報酬を獲得しよう。',
      vi: '⚡ Boss Thế Giới ChronoRaid Arena đang mở! Chiến raid 90 giây không tốn phí gas mở đầu và nhận ngay link giới thiệu 15% hoa hồng tức thì trên chuỗi.',
    },
    kol_invite_dm_en:
      'Claim your deterministic 15% ArenaVault.sol referral link — payouts stream atomically in the same block on Kaia & Sonic.',
    channels: {
      discord: 'ready',
      telegram: 'ready',
      line_oa: 'ready',
      x_webhook: 'ready',
    },
    updated_at: new Date().toISOString(),
  };

  let cloudSeeded = false;

  async function ensureCloudSeeded() {
    if (!useCloud || cloudSeeded) return;
    const existing = await fsGet('state/global');
    if (!existing) {
      await fsSet('state/global', memGlobal);
      for (const [, entry] of memLeaderboard) {
        await fsSet(`leaderboard/${docIdForHandle(entry.handle)}`, entry);
      }
    }
    cloudSeeded = true;
  }

  return {
    isFirestoreBacked: useCloud,

    async getGlobalState() {
      if (useCloud) {
        await ensureCloudSeeded();
        const doc = await fsGet('state/global');
        if (doc) {
          let names = seedBoss.names;
          try {
            if (doc.names_json) names = JSON.parse(doc.names_json);
          } catch {
            names = seedBoss.names;
          }
          return { ...doc, names, persistence: 'firestore-native-tokyo' };
        }
      }
      return {
        ...memGlobal,
        names: JSON.parse(memGlobal.names_json),
        persistence: 'memory',
      };
    },

    async updateGlobalState(patch) {
      return this.mutateGlobalState((curr) => ({ ...curr, ...patch }));
    },

    async mutateGlobalState(mutatorFn) {
      return withKeyLock('global:state', async () => {
        if (useCloud) {
          await ensureCloudSeeded();
          for (let attempt = 0; attempt < 4; attempt++) {
            const meta = await fsGetWithMeta('state/global');
            const curr = meta.exists && meta.data ? meta.data : memGlobal;
            const nextRaw = await mutatorFn(curr);
            const nextState = {
              ...curr,
              ...nextRaw,
              current_hp: safeInt(nextRaw.current_hp, 0, 10_000_000, safeInt(curr.current_hp, 0, 10_000_000, 214850)),
              max_hp: safeInt(nextRaw.max_hp, 1_000, 10_000_000, safeInt(curr.max_hp, 1_000, 10_000_000, 250000)),
              active_prize_pool_usd: Number.isFinite(Number(nextRaw.active_prize_pool_usd))
                ? Number(Number(nextRaw.active_prize_pool_usd).toFixed(4))
                : Number(curr.active_prize_pool_usd || 148.5),
            };
            try {
              const saved = await fsSetWithPrecondition('state/global', nextState, {
                exists: meta.exists,
                updateTime: meta.updateTime,
              });
              memGlobal = saved || nextState;
              return memGlobal;
            } catch (err) {
              if (err && err.isPrecondition && attempt < 3) continue;
              throw err;
            }
          }
        }
        const nextLocal = await mutatorFn(memGlobal);
        memGlobal = {
          ...memGlobal,
          ...nextLocal,
          current_hp: safeInt(nextLocal.current_hp, 0, 10_000_000, memGlobal.current_hp),
          active_prize_pool_usd: Number.isFinite(Number(nextLocal.active_prize_pool_usd))
            ? Number(Number(nextLocal.active_prize_pool_usd).toFixed(4))
            : memGlobal.active_prize_pool_usd,
        };
        return memGlobal;
      });
    },

    async getSession(accountId) {
      if (useCloud) {
        await ensureCloudSeeded();
        const doc = await fsGet(`sessions/${accountId}`);
        if (doc) {
          let claimed_quests = [];
          try {
            if (doc.claimed_quests_json) claimed_quests = JSON.parse(doc.claimed_quests_json);
          } catch {
            claimed_quests = [];
          }
          return { ...doc, claimed_quests };
        }
      }
      return (
        memSessions.get(accountId) || {
          account_id: accountId,
          session_token_sha256: '',
          sponsored_moves_used: 0,
          bonus_free_moves: 0,
          relic_bonus_moves: 0,
          claimed_quests: [],
          season_pass_active: false,
          pact_inviter: '',
          pact_partners_count: 0,
          pact_bonus_awarded: false,
          payout_wallet: '',
          wallet_ownership_verified: false,
          tg_user_id: '',
          tg_username: '',
          physics_verified_raids: 0,
          raid_streak_days: 0,
          last_raid_utc_date: '',
          pre_raid_bonus_dmg: 0,
        }
      );
    },

    async sessionExists(accountId) {
      const cleanId = String(accountId || '').toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(cleanId)) return false;
      if (useCloud) {
        await ensureCloudSeeded();
        const doc = await fsGet(`sessions/${cleanId}`);
        return Boolean(doc && (doc.onboarded_at || doc.session_token_sha256));
      }
      const m = memSessions.get(cleanId) || memSessions.get(accountId);
      return Boolean(m && (m.onboarded_at || m.session_token_sha256));
    },

    async saveSession(accountId, sessionObj, _precond = null) {
      const claimedArr = Array.isArray(sessionObj.claimed_quests)
        ? sessionObj.claimed_quests.filter((q) => typeof q === 'string').slice(0, 10)
        : [];
      const nowIso = new Date().toISOString();
      const usedMoves = safeInt(sessionObj.sponsored_moves_used, 0, 1_000_000, 0);
      const passActive = Boolean(sessionObj.season_pass_active);
      const firstRaidAt =
        sessionObj.first_raid_at || (usedMoves > 0 || passActive ? nowIso : '');
      const normalizedSurface =
        sessionObj.surface === 'telegram_miniapp'
          ? 'telegram_miniapp'
          : sessionObj.surface === 'cli'
            ? 'cli'
            : 'web';
      const clean = {
        account_id: accountId,
        session_token_sha256: String(sessionObj.session_token_sha256 || ''),
        handle: sanitizeStoredHandle(sessionObj.handle),
        chain: sessionObj.chain === 'kaia' ? 'kaia' : (sessionObj.chain === 'sonic' ? 'sonic' : ''),
        surface: normalizedSurface,
        is_bot: Boolean(sessionObj.is_bot),
        sponsored_moves_used: usedMoves,
        bonus_free_moves: safeInt(sessionObj.bonus_free_moves, 0, 11, 0),
        relic_bonus_moves: safeInt(sessionObj.relic_bonus_moves, 0, 25, 0),
        claimed_quests_json: JSON.stringify(claimedArr),
        season_pass_active: passActive,
        pact_inviter: /^0x[0-9a-fA-F]{40}$/.test(String(sessionObj.pact_inviter || ''))
          ? String(sessionObj.pact_inviter).toLowerCase()
          : '',
        pact_partners_count: safeInt(sessionObj.pact_partners_count, 0, 1000, 0),
        pact_bonus_awarded: Boolean(sessionObj.pact_bonus_awarded),
        payout_wallet: /^0x[0-9a-fA-F]{40}$/.test(String(sessionObj.payout_wallet || ''))
          ? String(sessionObj.payout_wallet)
          : '',
        wallet_ownership_verified: Boolean(sessionObj.wallet_ownership_verified),
        tg_user_id: /^\d{3,20}$/.test(String(sessionObj.tg_user_id || ''))
          ? String(sessionObj.tg_user_id)
          : '',
        tg_username: sanitizeStoredHandle(sessionObj.tg_username || ''),
        physics_verified_raids: safeInt(sessionObj.physics_verified_raids, 0, 1_000_000, 0),
        raid_streak_days: safeInt(sessionObj.raid_streak_days, 0, 365, 0),
        last_raid_utc_date: /^\d{4}-\d{2}-\d{2}$/.test(String(sessionObj.last_raid_utc_date || ''))
          ? String(sessionObj.last_raid_utc_date)
          : '',
        pre_raid_bonus_dmg: safeInt(sessionObj.pre_raid_bonus_dmg, 0, 3500, 0),
        onboarded_at: String(sessionObj.onboarded_at || sessionObj.updated_at || nowIso),
        first_raid_at: String(firstRaidAt),
        updated_at: nowIso,
      };
      if (useCloud) {
        await ensureCloudSeeded();
        if (_precond) {
          await fsSetWithPrecondition(`sessions/${accountId}`, clean, _precond);
        } else {
          await fsSet(`sessions/${accountId}`, clean);
        }
      }
      memSessions.set(accountId, { ...clean, claimed_quests: claimedArr });
      return { ...clean, claimed_quests: claimedArr };
    },

    async mutateSession(accountId, mutatorFn) {
      return withKeyLock(`sess:${String(accountId).toLowerCase()}`, async () => {
        if (useCloud) {
          await ensureCloudSeeded();
          for (let attempt = 0; attempt < 4; attempt++) {
            const meta = await fsGetWithMeta(`sessions/${accountId}`);
            let curr;
            if (meta.exists && meta.data) {
              let claimed_quests = [];
              try {
                if (meta.data.claimed_quests_json) claimed_quests = JSON.parse(meta.data.claimed_quests_json);
              } catch {
                claimed_quests = [];
              }
              curr = { ...meta.data, claimed_quests };
            } else {
              curr = await this.getSession(accountId);
            }
            const nextObj = await mutatorFn(curr);
            if (
              curr.payout_wallet &&
              nextObj.payout_wallet &&
              String(curr.payout_wallet).toLowerCase() !== String(nextObj.payout_wallet).toLowerCase()
            ) {
              throw new Error('PAYOUT_WALLET_ALREADY_LOCKED');
            }
            try {
              const saved = await this.saveSession(
                accountId,
                { ...nextObj, payout_wallet: curr.payout_wallet || nextObj.payout_wallet || '' },
                { exists: meta.exists, updateTime: meta.updateTime }
              );
              return saved;
            } catch (err) {
              if (err && err.isPrecondition && attempt < 3) continue;
              throw err;
            }
          }
        }
        const currMem = await this.getSession(accountId);
        const nextMem = await mutatorFn(currMem);
        if (
          currMem.payout_wallet &&
          nextMem.payout_wallet &&
          String(currMem.payout_wallet).toLowerCase() !== String(nextMem.payout_wallet).toLowerCase()
        ) {
          throw new Error('PAYOUT_WALLET_ALREADY_LOCKED');
        }
        return this.saveSession(accountId, {
          ...nextMem,
          payout_wallet: currMem.payout_wallet || nextMem.payout_wallet || '',
        });
      });
    },

    async bindPayoutWallet({ accountId, handle, chain = 'sonic', payoutWallet, ownershipVerified = false }) {
      const validWallet = /^0x[0-9a-fA-F]{40}$/.test(String(payoutWallet || '')) ? String(payoutWallet) : '';
      if (!validWallet) throw new Error('INVALID_EVM_PAYOUT_WALLET');
      let effHandle = 'Raider';
      const updatedSess = await this.mutateSession(accountId, (sess) => {
        if (sess.payout_wallet && String(sess.payout_wallet).toLowerCase() !== validWallet.toLowerCase()) {
          throw new Error('PAYOUT_WALLET_ALREADY_LOCKED');
        }
        effHandle = sanitizeStoredHandle(handle || sess.handle) || 'Raider';
        const effChain = chain === 'kaia' ? 'kaia' : (sess.chain === 'kaia' ? 'kaia' : 'sonic');
        return {
          ...sess,
          handle: effHandle,
          chain: effChain,
          payout_wallet: validWallet,
          wallet_ownership_verified: Boolean(sess.wallet_ownership_verified || ownershipVerified),
        };
      });

      // Q4M-FE-01 & Q4M-V58-11 Fix: Key leaderboard rows by authenticated accountId and track verified ownership / probe status
      const acctDocId = docIdForAccount(accountId, effHandle);
      const legacyDocId = docIdForHandle(effHandle);
      const isProbeSess = Boolean(updatedSess.is_bot || updatedSess.surface === 'cli');
      if (useCloud) {
        await ensureCloudSeeded();
        const existingAcct = await fsGet(`leaderboard/${acctDocId}`);
        const existingLegacy = existingAcct ? null : await fsGet(`leaderboard/${legacyDocId}`);
        const targetEntry = existingAcct || (existingLegacy && (!existingLegacy.account_id || existingLegacy.account_id === accountId) ? existingLegacy : null);
        const targetId = existingAcct ? acctDocId : (targetEntry ? legacyDocId : acctDocId);
        if (targetEntry) {
          if (targetEntry.payout_wallet && String(targetEntry.payout_wallet).toLowerCase() !== validWallet.toLowerCase()) {
            throw new Error('PAYOUT_WALLET_ALREADY_LOCKED');
          }
          await fsSet(`leaderboard/${targetId}`, {
            ...targetEntry,
            account_id: accountId,
            payout_wallet: validWallet,
            wallet_ownership_verified: Boolean(targetEntry.wallet_ownership_verified || updatedSess.wallet_ownership_verified),
            is_probe: Boolean(targetEntry.is_probe || isProbeSess),
            updated_at: new Date().toISOString(),
          });
        }
      } else {
        const exAcct = memLeaderboard.get(acctDocId);
        const exLegacy = exAcct ? null : memLeaderboard.get(legacyDocId);
        const targetEntry = exAcct || (exLegacy && (!exLegacy.account_id || exLegacy.account_id === accountId) ? exLegacy : null);
        const targetId = exAcct ? acctDocId : (targetEntry ? legacyDocId : acctDocId);
        if (targetEntry) {
          if (targetEntry.payout_wallet && String(targetEntry.payout_wallet).toLowerCase() !== validWallet.toLowerCase()) {
            throw new Error('PAYOUT_WALLET_ALREADY_LOCKED');
          }
          memLeaderboard.set(targetId, {
            ...targetEntry,
            account_id: accountId,
            payout_wallet: validWallet,
            wallet_ownership_verified: Boolean(targetEntry.wallet_ownership_verified || updatedSess.wallet_ownership_verified),
            is_probe: Boolean(targetEntry.is_probe || isProbeSess),
          });
        }
      }
      return updatedSess;
    },

    async recordPactAssist({ inviterAccountId, inviteeAccountId, rawDamage }) {
      const invId = String(inviterAccountId || '').toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(invId) || invId === String(inviteeAccountId || '').toLowerCase()) {
        return null;
      }
      const invSess = await this.getSession(invId);
      const assistDmg = Math.max(50, Math.min(1900, Math.round(Number(rawDamage || 0) * 0.2)));
      const nextPartners = Math.min(25, Number(invSess.pact_partners_count || 0) + 1);
      const nextBonus = Math.min(11, Number(invSess.bonus_free_moves || 0) + (Number(invSess.pact_partners_count || 0) > 0 ? 0 : 5));
      await this.saveSession(invId, {
        ...invSess,
        pact_partners_count: nextPartners,
        bonus_free_moves: nextBonus,
      });
      if (invSess.handle) {
        await this.recordDamage({
          accountId: invId,
          handle: invSess.handle,
          chain: invSess.chain === 'kaia' ? 'kaia' : 'sonic',
          damage: assistDmg,
          payoutWallet: invSess.payout_wallet || '',
        });
      }
      return { inviterAccountId: invId, inviterHandle: invSess.handle || '', assistDamageMirrored: assistDmg };
    },

    async recordFirstBloodIntent({ accountId, handle, chain, payoutWallet, raidDay }) {
      const cleanWallet = String(payoutWallet || '').toLowerCase();
      const chainKey = chain === 'kaia' ? 'kaia' : 'sonic';
      const docId = `${chainKey}_${cleanWallet}`;
      const existingMem = memFirstBloodIntents.get(docId);
      if (existingMem && !useCloud) return existingMem;
      const intent = {
        intent_id: docId,
        account_id: accountId,
        handle: String(handle || 'Raider').slice(0, 28),
        chain: chainKey,
        payout_wallet: payoutWallet,
        raid_day: Number(raidDay || 1),
        physics_verified: true,
        amount_wei: '50000000000000000',
        amount_human: chainKey === 'kaia' ? '0.0500 KAIA' : '0.0500 S',
        status: 'pending_airgapped_signature',
        created_at: new Date().toISOString(),
      };
      memFirstBloodIntents.set(docId, intent);
      if (useCloud) {
        await ensureCloudSeeded();
        const existing = await fsGet(`first_blood_intents/${docId}`);
        if (existing) return existing;
        await fsSet(`first_blood_intents/${docId}`, intent);
      }
      return intent;
    },

    async recordDamage({ accountId = '', handle, chain, damage, payoutWallet = '', walletOwnershipVerified = false, isProbe = false, raidDay = 0 }) {
      const acctDocId = docIdForAccount(accountId, handle);
      const legacyDocId = docIdForHandle(handle);
      const validWallet = /^0x[0-9a-fA-F]{40}$/.test(payoutWallet) ? payoutWallet : '';
      if (useCloud) {
        await ensureCloudSeeded();
        const exAcct = accountId ? await fsGet(`leaderboard/${acctDocId}`) : null;
        const exLegacy = exAcct ? null : await fsGet(`leaderboard/${legacyDocId}`);
        const canUseLegacy = Boolean(exLegacy && (!exLegacy.account_id || exLegacy.account_id === accountId));
        const targetId = exAcct ? acctDocId : (canUseLegacy ? legacyDocId : acctDocId);
        const existing = exAcct || (canUseLegacy ? exLegacy : null) || {
          account_id: accountId,
          handle,
          chain,
          damage: 0,
          referrals: 0,
          payout_wallet: '',
        };
        const lockedWallet = existing.payout_wallet || validWallet || '';
        const updated = {
          account_id: existing.account_id || accountId || '',
          handle,
          chain,
          damage: Number(existing.damage || 0) + damage,
          last_raid_day: Number(raidDay || existing.last_raid_day || 0),
          referrals: Number(existing.referrals || 0),
          payout_wallet: lockedWallet,
          wallet_ownership_verified: Boolean(existing.wallet_ownership_verified || walletOwnershipVerified),
          is_probe: Boolean(existing.is_probe || isProbe),
          updated_at: new Date().toISOString(),
        };
        await fsSet(`leaderboard/${targetId}`, updated);
        return updated;
      }
      const exAcct = accountId ? memLeaderboard.get(acctDocId) : null;
      const exLegacy = exAcct ? null : memLeaderboard.get(legacyDocId);
      const canUseLegacy = Boolean(exLegacy && (!exLegacy.account_id || exLegacy.account_id === accountId));
      const targetId = exAcct ? acctDocId : (canUseLegacy ? legacyDocId : acctDocId);
      const existing = exAcct || (canUseLegacy ? exLegacy : null) || {
        account_id: accountId,
        handle,
        chain,
        damage: 0,
        referrals: 0,
        payout_wallet: '',
      };
      const lockedWallet = existing.payout_wallet || validWallet || '';
      const updated = {
        ...existing,
        account_id: existing.account_id || accountId || '',
        handle,
        chain,
        damage: existing.damage + damage,
        last_raid_day: Number(raidDay || existing.last_raid_day || 0),
        payout_wallet: lockedWallet,
        wallet_ownership_verified: Boolean(existing.wallet_ownership_verified || walletOwnershipVerified),
        is_probe: Boolean(existing.is_probe || isProbe),
      };
      memLeaderboard.set(targetId, updated);
      return updated;
    },

    async getLeaderboard(limit = 12) {
      if (useCloud) {
        await ensureCloudSeeded();
        const docs = await fsList('leaderboard', 40);
        return docs.sort((a, b) => Number(b.damage || 0) - Number(a.damage || 0)).slice(0, limit);
      }
      return [...memLeaderboard.values()]
        .sort((a, b) => b.damage - a.damage)
        .slice(0, limit);
    },

    async registerWaitlist({ wallet, handle, contact, chain, referrer }) {
      if (useCloud) {
        await ensureCloudSeeded();
        const existing = await fsGet(`waitlist/${wallet}`);
        const g = (await fsGet('state/global')) || memGlobal;
        let nextCount = Number(g.waitlist_count || 142);
        if (!existing) {
          await fsSet(`waitlist/${wallet}`, {
            wallet,
            handle,
            contact,
            chain,
            referrer,
            created_at: new Date().toISOString(),
          });
          nextCount += 1;
          await fsSet('state/global', { ...g, waitlist_count: nextCount });
        }
        return { totalWaitlistCount: nextCount };
      }

      if (!memWaitlist.has(wallet)) {
        memWaitlist.set(wallet, { wallet, handle, contact, chain, referrer });
        memGlobal.waitlist_count += 1;
      }
      return { totalWaitlistCount: memGlobal.waitlist_count };
    },

    async recordAgentRun(runObj) {
      const clean = {
        role: String(runObj.role || 'growth-localizer'),
        model: String(runObj.model || 'gemini-helium'),
        boss_rotated: Boolean(runObj.boss_rotated),
        summary: String(runObj.summary || '').slice(0, 280),
        created_at: String(runObj.created_at || new Date().toISOString()),
      };
      memAgentRuns.push(clean);
      return clean;
    },

    async getLatestAgentRuns(limit = 10) {
      const cap = Math.max(1, Math.min(25, Number(limit || 10)));
      if (useCloud) {
        const queried = await fsQueryDesc('agent_runs', 'created_at', cap);
        if (Array.isArray(queried) && queried.length > 0) {
          return queried.slice(0, cap);
        }
        const docs = await fsList('agent_runs', 400);
        return docs
          .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
          .slice(0, cap);
      }
      return [...memAgentRuns]
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
        .slice(0, cap);
    },

    async getLatestGrowthDrop() {
      if (useCloud) {
        const doc = await fsGet('state/latest_growth');
        if (doc) {
          let posts = memGrowthDrop.posts;
          let channels = memGrowthDrop.channels;
          try {
            if (doc.posts_json) posts = JSON.parse(doc.posts_json);
          } catch {
            posts = memGrowthDrop.posts;
          }
          try {
            if (doc.channels_json) channels = JSON.parse(doc.channels_json);
          } catch {
            channels = memGrowthDrop.channels;
          }
          return {
            campaign_theme: doc.campaign_theme || memGrowthDrop.campaign_theme,
            posts,
            kol_invite_dm_en: doc.kol_invite_dm_en || memGrowthDrop.kol_invite_dm_en,
            channels,
            gcs_uri: doc.gcs_uri || null,
            updated_at: doc.updated_at || memGrowthDrop.updated_at,
            source: 'firestore-growth-localizer',
          };
        }
      }
      return { ...memGrowthDrop, source: 'seed-fallback' };
    },

    async getOrInitSharedTicketSecret() {
      if (process.env.RAID_TICKET_HMAC_SECRET) return process.env.RAID_TICKET_HMAC_SECRET;
      if (memTicketHmacSecret) return memTicketHmacSecret;
      if (useCloud) {
        await ensureCloudSeeded();
        const doc = await fsGet('internal_engine_secrets/raid_ticket_hmac');
        if (doc && typeof doc.secret_hex === 'string' && doc.secret_hex.length >= 64) {
          memTicketHmacSecret = doc.secret_hex;
          return memTicketHmacSecret;
        }
        const generated = crypto.randomBytes(32).toString('hex');
        await fsSet('internal_engine_secrets/raid_ticket_hmac', {
          secret_hex: generated,
          created_at: new Date().toISOString(),
        });
        memTicketHmacSecret = generated;
        return memTicketHmacSecret;
      }
      memTicketHmacSecret = crypto.randomBytes(32).toString('hex');
      return memTicketHmacSecret;
    },

    async consumeRaidTicketNonce(nonce, expiresAtMs) {
      const cleanNonce = String(nonce || '').replace(/[^0-9a-f]/gi, '');
      if (!cleanNonce) throw new Error('ANTI_CHEAT_INVALID_TICKET_NONCE');
      const now = Date.now();
      for (const [k, exp] of memConsumedTickets.entries()) {
        if (exp <= now) memConsumedTickets.delete(k);
      }
      if (memConsumedTickets.has(cleanNonce)) {
        throw new Error('ANTI_CHEAT_REPLAY_BLOCKED: Raid ticket already settled');
      }
      if (useCloud) {
        try {
          await fsSetWithPrecondition(
            `consumed_raid_tickets/${cleanNonce}`,
            {
              nonce: cleanNonce,
              expires_at_ms: Number(expiresAtMs),
              consumed_at: new Date().toISOString(),
            },
            { exists: false }
          );
        } catch (err) {
          if (err && err.isPrecondition) {
            throw new Error('ANTI_CHEAT_REPLAY_BLOCKED: Raid ticket already settled');
          }
          throw err;
        }
      }
      memConsumedTickets.set(cleanNonce, expiresAtMs);
    },

    async consumeSeasonPassTxHash(txHash, accountId, chainId) {
      const cleanTx = String(txHash || '').toLowerCase();
      if (!/^0x[0-9a-f]{64}$/.test(cleanTx)) throw new Error('INVALID_PASS_TX_HASH');
      if (memConsumedPassTxs.has(cleanTx)) throw new Error('PASS_TX_ALREADY_CONSUMED');
      if (useCloud) {
        try {
          await fsSetWithPrecondition(
            `consumed_pass_txs/${cleanTx}`,
            {
              tx_hash: cleanTx,
              account_id: accountId,
              chain_id: Number(chainId),
              consumed_at: new Date().toISOString(),
            },
            { exists: false }
          );
        } catch (err) {
          if (err && err.isPrecondition) throw new Error('PASS_TX_ALREADY_CONSUMED');
          throw err;
        }
      }
      memConsumedPassTxs.add(cleanTx);
    },

    async consumeRelicTxHash(txHash, accountId, chainId) {
      const cleanTx = String(txHash || '').toLowerCase();
      if (!/^0x[0-9a-f]{64}$/.test(cleanTx)) throw new Error('INVALID_RELIC_TX_HASH');
      if (memConsumedRelicTxs.has(cleanTx)) throw new Error('RELIC_TX_ALREADY_CONSUMED');
      if (useCloud) {
        try {
          await fsSetWithPrecondition(
            `consumed_relic_txs/${cleanTx}`,
            {
              tx_hash: cleanTx,
              account_id: accountId,
              chain_id: Number(chainId),
              consumed_at: new Date().toISOString(),
            },
            { exists: false }
          );
        } catch (err) {
          if (err && err.isPrecondition) throw new Error('RELIC_TX_ALREADY_CONSUMED');
          throw err;
        }
      }
      memConsumedRelicTxs.add(cleanTx);
    },

    async bindVerifiedTelegramUser(tgUserId, accountId) {
      const cleanTgId = String(tgUserId || '').trim();
      const cleanAcct = String(accountId || '').trim().toLowerCase();
      if (!/^\d{3,20}$/.test(cleanTgId) || !/^0x[0-9a-f]{40}$/.test(cleanAcct)) return false;
      if (useCloud) {
        await ensureCloudSeeded();
        const existing = await fsGet(`tg_user_bindings/${cleanTgId}`);
        if (existing && existing.account_id && String(existing.account_id).toLowerCase() !== cleanAcct) {
          return false;
        }
        if (!existing) {
          try {
            await fsSetWithPrecondition(
              `tg_user_bindings/${cleanTgId}`,
              { tg_user_id: cleanTgId, account_id: cleanAcct, bound_at: new Date().toISOString() },
              { exists: false }
            );
          } catch (err) {
            if (err && err.isPrecondition) return false;
            throw err;
          }
        }
        return true;
      }
      const prev = memTgUserBindings.get(cleanTgId);
      if (prev && prev !== cleanAcct) return false;
      memTgUserBindings.set(cleanTgId, cleanAcct);
      return true;
    },

    async reserveGlobalDailySponsoredMove(maxDaily = 5000) {
      const utcDay = new Date().toISOString().slice(0, 10);
      const curMem = memDailySponsoredCounts.get(utcDay) || 0;
      if (curMem >= maxDaily) return false;
      if (useCloud) {
        await ensureCloudSeeded();
        for (let attempt = 0; attempt < 3; attempt++) {
          const meta = await fsGetWithMeta(`daily_sponsored_caps/${utcDay}`);
          const count = meta.exists && meta.data ? Number(meta.data.count || 0) : 0;
          if (count >= maxDaily) {
            memDailySponsoredCounts.set(utcDay, count);
            return false;
          }
          try {
            await fsSetWithPrecondition(
              `daily_sponsored_caps/${utcDay}`,
              { utc_day: utcDay, count: count + 1, updated_at: new Date().toISOString() },
              { exists: meta.exists, updateTime: meta.updateTime }
            );
            memDailySponsoredCounts.set(utcDay, count + 1);
            return true;
          } catch (err) {
            if (err && err.isPrecondition && attempt < 2) continue;
            throw err;
          }
        }
      }
      memDailySponsoredCounts.set(utcDay, curMem + 1);
      return true;
    },

    async getContractsState() {
      if (useCloud) {
        const doc = await fsGet('state/contracts');
        if (doc) return doc;
      }
      return {};
    },

    async hasGaslessGenesisClaimMarker(wallet = '') {
      const clean = String(wallet || '').trim().toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(clean)) return false;
      if (!useCloud) return false;
      const [gcDoc, gpDoc] = await Promise.all([
        fsGet(`genesis_claims/${clean}`).catch(() => null),
        fsGet(`gasless_chrono_pushes/${clean}`).catch(() => null),
      ]);
      return Boolean((gcDoc && gcDoc.tx_hash) || (gpDoc && gpDoc.tx_hash));
    },

    async getClaimableBountyVouchers(wallet = '') {
      const clean = String(wallet || '').trim().toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(clean)) return [];
      if (useCloud) {
        const docs = await fsList('bounty_vouchers', 100);
        return docs
          .filter((d) => String(d.player || '').toLowerCase() === clean && d.status !== 'superseded_by_top3')
          .sort((a, b) => Number(b.raid_day || 0) - Number(a.raid_day || 0));
      }
      return [...memVouchers.values()].filter((d) => String(d.player || '').toLowerCase() === clean);
    },

    async getLatestBountyPayouts() {
      if (useCloud) {
        const doc = await fsGet('state/latest_bounty_payouts');
        if (doc && doc.summary_json) {
          try {
            return JSON.parse(doc.summary_json);
          } catch {
            return {};
          }
        }
      }
      return {
        raid_day: memGlobal.day_index,
        daily_unlock_pct: 10,
        rank_split_pct: [50, 30, 20],
        chains: {
          kaia: { active_pool_human: '20.2500 KAIA', daily_top3_unlock_human: '2.0250 KAIA', open_spots_remaining: 3, vouchers: [] },
          sonic: { active_pool_human: '20.2500 S', daily_top3_unlock_human: '2.0250 S', open_spots_remaining: 3, vouchers: [] },
        },
      };
    },

    async findVerifiedSessionForAirdrop({ accountId = '', wallet = '' } = {}) {
      if (accountId && accountId.startsWith('0x')) {
        const direct = await this.getSession(accountId);
        if (Number(direct.physics_verified_raids || 0) >= 1) return direct;
        // Only merge sibling (:kaia <-> :sonic) session belonging to the exact same player handle!
        if (direct.handle) {
          const altChain = direct.chain === 'kaia' ? 'sonic' : 'kaia';
          const altHash = crypto.createHash('sha256').update(`${direct.handle}:${altChain}`).digest('hex');
          const altSess = await this.getSession('0x' + altHash.slice(0, 40));
          if (Number(altSess.physics_verified_raids || 0) >= 1) {
            const merged = await this.saveSession(accountId, {
              ...direct,
              physics_verified_raids: Math.max(Number(direct.physics_verified_raids || 0), Number(altSess.physics_verified_raids || 0)),
              claimed_quests: Array.from(new Set([...(direct.claimed_quests || []), ...(altSess.claimed_quests || [])])),
              pact_inviter: direct.pact_inviter || altSess.pact_inviter || '',
            });
            return merged;
          }
        }
        return direct;
      }
      const cleanW = String(wallet || '').trim().toLowerCase();
      if (/^0x[0-9a-f]{40}$/.test(cleanW)) {
        const list = useCloud ? await fsList('sessions', 400) : [...memSessions.values()];
        const match = list.find((s) => !s.is_bot && String(s.payout_wallet || '').toLowerCase() === cleanW && Number(s.physics_verified_raids || 0) >= 1);
        if (match) {
          let claimed_quests = Array.isArray(match.claimed_quests) ? match.claimed_quests : [];
          try {
            if (!claimed_quests.length && match.claimed_quests_json) claimed_quests = JSON.parse(match.claimed_quests_json);
          } catch {}
          return { ...match, claimed_quests };
        }
      }
      return null;
    },

    async getFunnelMetrics() {
      const SEED_HANDLES = new Set(['Seoul Blade #8217', 'SonicVortex.s', 'Tokyo VoidWalker', 'SaigonRaider_VN', 'AuditProbe', 'AirdropQAProbe', 'PhaseCVerify', 'Verify-kaia', 'Verify-sonic']);
      const summarizeFunnel = (sessions, leaders, waitlistCount, socialDoc = null) => {
        const organicRaiders = leaders.filter((l) => !SEED_HANDLES.has(String(l.handle || '')));
        let tgQuests = 0;
        let xQuests = 0;
        let shareQuests = 0;
        let humanSessions = 0;
        let crawlerSessions = 0;
        let activeHumanSessions = 0;
        let passiveHumanSessions = 0;
        let webHumanSessions = 0;
        let tgMiniAppSessions = 0;

        for (const s of sessions) {
          const cq = String(s.claimed_quests_json || JSON.stringify(s.claimed_quests || []));
          if (cq.includes('tg_channel')) tgQuests++;
          if (cq.includes('x_follow')) xQuests++;
          if (cq.includes('x_repost_ref')) shareQuests++;

          if (s.is_bot) {
            crawlerSessions++;
          } else {
            humanSessions++;
            if (String(s.surface || 'web') === 'telegram_miniapp') tgMiniAppSessions++;
            else webHumanSessions++;
            const engaged = Number(s.sponsored_moves_used || 0) > 0 || Boolean(s.season_pass_active);
            if (engaged) activeHumanSessions++;
            else passiveHumanSessions++;
          }
        }

        const conversionPct =
          humanSessions > 0 ? Number(((activeHumanSessions / humanSessions) * 100).toFixed(1)) : 0;
        const dropoffPct =
          humanSessions > 0 ? Number(((passiveHumanSessions / humanSessions) * 100).toFixed(1)) : 0;

        return {
          target_active_users_48h: 100,
          total_sessions_onboarded: sessions.length,
          human_sessions_onboarded: humanSessions,
          crawler_sessions_onboarded: crawlerSessions,
          active_sessions_with_raid: activeHumanSessions,
          passive_lander_sessions: passiveHumanSessions,
          lander_to_raid_conversion_pct: conversionPct,
          passive_dropoff_pct: dropoffPct,
          surfaces: {
            web: webHumanSessions,
            telegram_miniapp: tgMiniAppSessions,
          },
          total_leaderboard_raiders: leaders.length,
          organic_active_raiders: organicRaiders.length,
          evm_wallets_bound_for_bounty: leaders.filter((l) => /^0x[0-9a-fA-F]{40}$/.test(String(l.payout_wallet || ''))).length,
          quest_claims: { telegram: tgQuests, x_follow: xQuests, x_share: shareQuests },
          referral_links_registered: waitlistCount,
          social_audience: socialDoc
            ? {
                x_username: socialDoc.x_username || 'chronoraidarena',
                x_followers: Number(socialDoc.x_followers || 0),
                x_tweet_count: Number(socialDoc.x_tweet_count || 0),
                telegram_channel: '@ChronoRaidArena',
                telegram_subscribers: Number(socialDoc.telegram_subscribers || 0),
                telegram_channel_photo_synced: Boolean(socialDoc.telegram_channel_photo_synced),
                updated_at: socialDoc.updated_at || '',
              }
            : {
                x_username: 'chronoraidarena',
                x_followers: 0,
                x_tweet_count: 0,
                telegram_channel: '@ChronoRaidArena',
                telegram_subscribers: 0,
                telegram_channel_photo_synced: false,
                updated_at: '',
              },
        };
      };

      if (useCloud) {
        await ensureCloudSeeded();
        const [sessions, leaders, waitlist, socialDoc] = await Promise.all([
          fsList('sessions', 1000),
          fsList('leaderboard', 500),
          fsList('waitlist', 500),
          fsGet('state/social_metrics').catch(() => null),
        ]);
        return summarizeFunnel(sessions, leaders, waitlist.length, socialDoc);
      }
      const sessions = [...memSessions.values()];
      const leaders = [...memLeaderboard.values()];
      return summarizeFunnel(sessions, leaders, memWaitlist.size, null);
    },
  };
}
