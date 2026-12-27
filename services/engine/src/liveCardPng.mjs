/**
 * Zero-dependency 1200x630 Dynamic Live Scoreboard & Battle Receipt PNG/SVG Renderer.
 *
 * Uses pure Node.js `node:zlib` (`deflateSync`) + fast RGB scanline rendering and a built-in
 * 5x7 arcade pixel font so `chronoraid-engine` (`node:22-alpine`) serves crisp `image/png`
 * OpenGraph / X / Telegram `sendPhoto` / Discord embed cards in <15ms with ZERO npm packages.
 */

import zlib from 'node:zlib';

const WIDTH = 1200;
const HEIGHT = 630;

// CRC32 lookup table for PNG chunk integrity
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(typeStr, dataBuf) {
  const typeBuf = Buffer.from(typeStr, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

// 5x7 uppercase/digit/symbol bitmap glyphs (each row is 5-bit int, MSB left)
const FONT_5X7 = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  'A': [14, 17, 17, 31, 17, 17, 17],
  'B': [30, 17, 17, 30, 17, 17, 30],
  'C': [14, 17, 16, 16, 16, 17, 14],
  'D': [30, 17, 17, 17, 17, 17, 30],
  'E': [31, 16, 16, 30, 16, 16, 31],
  'F': [31, 16, 16, 30, 16, 16, 16],
  'G': [14, 17, 16, 23, 17, 17, 15],
  'H': [17, 17, 17, 31, 17, 17, 17],
  'I': [31, 4, 4, 4, 4, 4, 31],
  'J': [7, 2, 2, 2, 18, 18, 12],
  'K': [17, 18, 20, 24, 20, 18, 17],
  'L': [16, 16, 16, 16, 16, 16, 31],
  'M': [17, 27, 21, 21, 17, 17, 17],
  'N': [17, 25, 21, 19, 17, 17, 17],
  'O': [14, 17, 17, 17, 17, 17, 14],
  'P': [30, 17, 17, 30, 16, 16, 16],
  'Q': [14, 17, 17, 17, 21, 18, 13],
  'R': [30, 17, 17, 30, 20, 18, 17],
  'S': [15, 16, 16, 14, 1, 1, 30],
  'T': [31, 4, 4, 4, 4, 4, 4],
  'U': [17, 17, 17, 17, 17, 17, 14],
  'V': [17, 17, 17, 17, 17, 10, 4],
  'W': [17, 17, 17, 21, 21, 27, 17],
  'X': [17, 17, 10, 4, 10, 17, 17],
  'Y': [17, 17, 10, 4, 4, 4, 4],
  'Z': [31, 1, 2, 4, 8, 16, 31],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 6, 8, 16, 31],
  '3': [30, 1, 1, 14, 1, 1, 30],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [14, 16, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 1, 14],
  ':': [0, 4, 4, 0, 4, 4, 0],
  '.': [0, 0, 0, 0, 0, 12, 12],
  ',': [0, 0, 0, 0, 4, 4, 8],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '+': [0, 4, 4, 31, 4, 4, 0],
  '/': [1, 2, 2, 4, 8, 8, 16],
  '%': [25, 25, 2, 4, 8, 19, 19],
  '#': [10, 31, 10, 10, 31, 10, 0],
  '!': [4, 4, 4, 4, 4, 0, 4],
  '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8],
  '[': [14, 8, 8, 8, 8, 8, 14],
  ']': [14, 2, 2, 2, 2, 2, 14],
  '$': [4, 15, 20, 14, 5, 30, 4],
  '&': [12, 18, 20, 8, 21, 18, 13],
  '_': [0, 0, 0, 0, 0, 0, 31],
  '|': [4, 4, 4, 4, 4, 4, 4],
};

function sanitizeAsciiUpper(text) {
  return String(text || '')
    .toUpperCase()
    .replace(/[^A-Z0-9 :.,\-+/%#!()[\]$&_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function fillRect(rgb, x0, y0, w, h, r, g, b) {
  const xStart = Math.max(0, Math.floor(x0));
  const yStart = Math.max(0, Math.floor(y0));
  const xEnd = Math.min(WIDTH, Math.floor(x0 + w));
  const yEnd = Math.min(HEIGHT, Math.floor(y0 + h));
  for (let y = yStart; y < yEnd; y++) {
    let idx = (y * WIDTH + xStart) * 3;
    for (let x = xStart; x < xEnd; x++) {
      rgb[idx] = r;
      rgb[idx + 1] = g;
      rgb[idx + 2] = b;
      idx += 3;
    }
  }
}

function strokeRect(rgb, x0, y0, w, h, thickness, r, g, b) {
  fillRect(rgb, x0, y0, w, thickness, r, g, b);
  fillRect(rgb, x0, y0 + h - thickness, w, thickness, r, g, b);
  fillRect(rgb, x0, y0, thickness, h, r, g, b);
  fillRect(rgb, x0 + w - thickness, y0, thickness, h, r, g, b);
}

function drawText(rgb, rawText, x0, y0, scale, r, g, b, maxChars = 64) {
  const text = sanitizeAsciiUpper(rawText).slice(0, maxChars);
  let cursorX = Math.floor(x0);
  const startY = Math.floor(y0);
  for (let i = 0; i < text.length; i++) {
    const glyph = FONT_5X7[text[i]] || FONT_5X7[' '];
    for (let row = 0; row < 7; row++) {
      const bits = glyph[row];
      if (!bits) continue;
      for (let col = 0; col < 5; col++) {
        if (bits & (1 << (4 - col))) {
          fillRect(rgb, cursorX + col * scale, startY + row * scale, scale, scale, r, g, b);
        }
      }
    }
    cursorX += 6 * scale;
    if (cursorX >= WIDTH - 24) break;
  }
}

const pngCache = new Map();

export function getCountdownToMidnightUtc(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const nextMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
  const sec = Math.max(0, Math.floor((nextMidnight - nowMs) / 1000));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  return { nextUnlockEpochMs: nextMidnight, secondsRemaining: sec, formatted: `${hrs}H ${String(mins).padStart(2, '0')}M` };
}

export function renderLiveScoreboardPng({
  dayIndex = 6,
  bossName = 'Solaris Behemoth VI',
  weakness = 'solar-flame',
  currentHp = 200000,
  maxHp = 200000,
  verifiedTop3 = [],
  openSlots = 6,
  raiderHandle = '',
  raiderDamage = 0,
  raiderRank = 0,
} = {}) {
  const hpPct = Math.max(1, Math.min(100, Math.round((Number(currentHp || 1) / Math.max(1, Number(maxHp || 1))) * 100)));
  const cd = getCountdownToMidnightUtc();
  const cacheKey = `${dayIndex}:${bossName}:${hpPct}:${openSlots}:${verifiedTop3.map((x) => `${x.handle}-${x.damage}`).join('|')}:${raiderHandle}:${raiderDamage}:${raiderRank}:${cd.formatted}`;
  const now = Date.now();
  const hit = pngCache.get(cacheKey);
  if (hit && now - hit.ts < 45_000) return hit.buf;

  const rgb = Buffer.alloc(WIDTH * HEIGHT * 3);

  // 1. Cyber-void background gradient
  for (let y = 0; y < HEIGHT; y++) {
    const t = y / HEIGHT;
    const r = Math.round(9 + 14 * (1 - t));
    const g = Math.round(12 + 16 * (1 - t));
    const b = Math.round(28 + 38 * (1 - t));
    let idx = y * WIDTH * 3;
    for (let x = 0; x < WIDTH; x++) {
      rgb[idx] = r;
      rgb[idx + 1] = g;
      rgb[idx + 2] = b;
      idx += 3;
    }
  }

  // Outer neon border & top accent bar
  strokeRect(rgb, 16, 16, WIDTH - 32, HEIGHT - 32, 4, 124, 92, 255);
  fillRect(rgb, 20, 20, WIDTH - 40, 8, 24, 224, 217);

  // Top Header Strip
  fillRect(rgb, 44, 44, 530, 38, 16, 36, 48);
  strokeRect(rgb, 44, 44, 530, 38, 2, 32, 227, 149);
  drawText(rgb, 'MAINNET LIVE : KAIA 8217 + SONIC 146', 60, 56, 2, 32, 227, 149, 44);

  fillRect(rgb, 760, 44, 396, 38, 38, 26, 18);
  strokeRect(rgb, 760, 44, 396, 38, 2, 255, 184, 48);
  drawText(rgb, `00:00 UTC PAYOUT IN ${cd.formatted}`, 778, 56, 2, 255, 184, 48, 32);

  // Title & Boss Identity
  drawText(rgb, 'CHRONORAID ARENA  -  90S AI BOSS RAID', 44, 102, 3, 24, 224, 217, 44);
  drawText(rgb, `DAY ${dayIndex}: ${bossName}`, 44, 140, 5, 255, 255, 255, 34);
  drawText(rgb, `WEAKNESS: ${weakness}  |  0 GAS POPUPS  |  +0.05 FIRST-BLOOD BOUNTY`, 44, 190, 2, 185, 198, 242, 74);

  // Boss HP Progress Bar
  fillRect(rgb, 44, 222, 1112, 42, 24, 28, 52);
  strokeRect(rgb, 44, 222, 1112, 42, 2, 124, 92, 255);
  const fillW = Math.max(18, Math.round((1104 * hpPct) / 100));
  fillRect(rgb, 48, 226, fillW, 34, 255, 73, 108);
  fillRect(rgb, 48, 226, fillW, 10, 255, 138, 76);
  drawText(
    rgb,
    `BOSS HP: ${Number(currentHp).toLocaleString('en-US')} / ${Number(maxHp).toLocaleString('en-US')} (${hpPct}%)`,
    64,
    236,
    2,
    255,
    255,
    255,
    60
  );

  // Player Battle Receipt Banner OR Scarcity Alert Banner
  if (raiderHandle && Number(raiderDamage) > 0) {
    fillRect(rgb, 44, 280, 1112, 58, 20, 52, 44);
    strokeRect(rgb, 44, 280, 1112, 58, 3, 32, 227, 149);
    const rkTag = raiderRank > 0 ? `RANK #${raiderRank}` : 'VERIFIED HIT';
    drawText(
      rgb,
      `CHALLENGE: ${raiderHandle} DEALT ${Number(raiderDamage).toLocaleString('en-US')} DMG (${rkTag})! TAP TO DETHRONE!`,
      62,
      300,
      2,
      255,
      220,
      90,
      86
    );
  } else {
    fillRect(rgb, 44, 280, 1112, 58, 34, 22, 64);
    strokeRect(rgb, 44, 280, 1112, 58, 2, 255, 184, 48);
    drawText(
      rgb,
      `BOUNTY ALERT: ${openSlots} OF 6 TOP-3 SLOTS OPEN TODAY (2.025 KAIA + 2.025 S POOL UNLOCK)!`,
      62,
      300,
      2,
      255,
      184,
      48,
      86
    );
  }

  // Top-3 Daily Mainnet Bounty Podium Cards
  const payouts = ['1.0125 KAIA + 1.0125 S', '0.6075 KAIA + 0.6075 S', '0.4050 KAIA + 0.4050 S'];
  for (let i = 0; i < 3; i++) {
    const cardX = 44 + i * 378;
    const cardY = 356;
    const cardW = 356;
    const cardH = 172;
    const entry = verifiedTop3[i] || null;
    fillRect(rgb, cardX, cardY, cardW, cardH, 16, 21, 42);
    strokeRect(rgb, cardX, cardY, cardW, cardH, 2, entry ? 24 : 32, entry ? 224 : 227, entry ? 217 : 149);

    drawText(rgb, `TOP #${i + 1} DAILY BOUNTY`, cardX + 18, cardY + 18, 2, 165, 178, 220, 26);
    drawText(rgb, payouts[i], cardX + 18, cardY + 48, 2, 255, 184, 48, 26);

    if (entry) {
      drawText(rgb, String(entry.handle || 'RAIDER'), cardX + 18, cardY + 88, 3, 255, 255, 255, 17);
      drawText(rgb, `${Number(entry.damage || 0).toLocaleString('en-US')} DMG LOCKED`, cardX + 18, cardY + 128, 2, 24, 224, 217, 26);
    } else {
      fillRect(rgb, cardX + 18, cardY + 84, cardW - 36, 36, 16, 56, 42);
      drawText(rgb, '[ OPEN BOUNTY SLOT ]', cardX + 32, cardY + 95, 2, 32, 227, 149, 24);
      drawText(rgb, '1 RAID + WALLET TAKES SPOT!', cardX + 18, cardY + 134, 2, 220, 230, 255, 27);
    }
  }

  // Footer CTA Bar
  fillRect(rgb, 44, 546, 1112, 48, 26, 20, 56);
  drawText(
    rgb,
    'CHRONORAID.COM/AIRDROP : 12,500 $CHRONO FOUNDING 100 DROP + 2,500 2-SIDED REFERRALS!',
    62,
    563,
    2,
    24,
    224,
    217,
    88
  );

  // Encode PNG (IHDR + zlib-compressed scanlines with filter byte 0 + IEND)
  const rawScanlines = Buffer.alloc(HEIGHT * (1 + WIDTH * 3));
  for (let y = 0; y < HEIGHT; y++) {
    const rowOut = y * (1 + WIDTH * 3);
    rawScanlines[rowOut] = 0; // Filter type 0 (None)
    rgb.copy(rawScanlines, rowOut + 1, y * WIDTH * 3, (y + 1) * WIDTH * 3);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr[8] = 8; // bit depth 8
  ihdr[9] = 2; // color type 2 (Truecolor RGB)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idatData = zlib.deflateSync(rawScanlines, { level: 3 });
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const outBuf = Buffer.concat([
    pngSig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idatData),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);

  if (pngCache.size >= 64) {
    const firstKey = pngCache.keys().next().value;
    pngCache.delete(firstKey);
  }
  pngCache.set(cacheKey, { ts: now, buf: outBuf });
  return outBuf;
}

export function renderAirdropEligibilityPng({
  wallet = '',
  sonic = {},
  kaia = {},
} = {}) {
  const cleanW = /^0x[0-9a-fA-F]{40}$/.test(String(wallet || '')) ? String(wallet) : '';
  const shortW = cleanW ? `${cleanW.slice(0, 6)}...${cleanW.slice(-4)}` : 'ANY 0X WALLET';
  const sSpots = Number(sonic.foundingSpotsRemaining ?? 100);
  const kSpots = Number(kaia.foundingSpotsRemaining ?? 100);
  const sClaimed = Boolean(sonic.hasClaimedGenesis);
  const kClaimed = Boolean(kaia.hasClaimedGenesis);
  const sElig = Boolean(sonic.walletLivenessOk);
  const kElig = Boolean(kaia.walletLivenessOk);
  const sAlloc = Number(sonic.totalAllocationChrono || 15000);
  const kAlloc = Number(kaia.totalAllocationChrono || 15000);

  const cacheKey = `airdrop:${cleanW.toLowerCase()}:${sSpots}:${kSpots}:${sClaimed}:${kClaimed}:${sElig}:${kElig}`;
  const now = Date.now();
  const hit = pngCache.get(cacheKey);
  if (hit && now - hit.ts < 45_000) return hit.buf;

  const rgb = Buffer.alloc(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++) {
    const t = y / HEIGHT;
    const r = Math.round(7 + 12 * (1 - t));
    const g = Math.round(16 + 22 * (1 - t));
    const b = Math.round(28 + 34 * (1 - t));
    let idx = y * WIDTH * 3;
    for (let x = 0; x < WIDTH; x++) {
      rgb[idx] = r;
      rgb[idx + 1] = g;
      rgb[idx + 2] = b;
      idx += 3;
    }
  }

  strokeRect(rgb, 16, 16, WIDTH - 32, HEIGHT - 32, 4, 32, 227, 149);
  fillRect(rgb, 20, 20, WIDTH - 40, 8, 255, 184, 48);

  // Top Header Pills
  fillRect(rgb, 44, 44, 560, 38, 14, 44, 38);
  strokeRect(rgb, 44, 44, 560, 38, 2, 32, 227, 149);
  drawText(rgb, 'SOURCIFY VERIFIED + LIVE ON DEXSCREENER & GECKOTERMINAL', 58, 56, 2, 32, 227, 149, 46);

  fillRect(rgb, 740, 44, 416, 38, 42, 28, 16);
  strokeRect(rgb, 740, 44, 416, 38, 2, 255, 184, 48);
  drawText(rgb, `5X FOUNDING SPOTS: ${sSpots + kSpots}/200 LEFT`, 758, 56, 2, 255, 184, 48, 33);

  // Headline
  drawText(rgb, 'CHRONORAID ARENA  -  $CHRONO GENESIS AIRDROP BADGE', 44, 102, 3, 24, 224, 217, 52);
  if (sClaimed || kClaimed) {
    drawText(rgb, `FOUNDER ${shortW} MINTED ON-CHAIN!`, 44, 142, 4, 32, 227, 149, 44);
  } else if (cleanW && (sElig || kElig)) {
    const tot = (sElig ? sAlloc : 0) + (kElig ? kAlloc : 0);
    drawText(rgb, `${shortW}: ELIGIBLE FOR ${tot.toLocaleString('en-US')} $CHRONO!`, 44, 142, 4, 255, 220, 80, 46);
  } else {
    drawText(rgb, 'CHECK YOUR SONIC & KAIA 0X WALLET (0 SIGNATURE)', 44, 142, 4, 255, 255, 255, 46);
  }
  drawText(
    rgb,
    '40,000,000 $CHRONO ESCROW PER CHAIN  |  12,500 5X FOUNDING DROP  |  +2,500 2-SIDED REFERRAL',
    44,
    188,
    2,
    188,
    205,
    245,
    90
  );

  // Two Chain Verification Cards
  const cards = [
    {
      x: 44,
      title: 'SONIC MAINNET (CHAIN 146  |  90% FEEM #282)',
      contract: 'CHRONO: 0XE497...8411  |  SPOOKYSWAP V2 LIQUID',
      claimed: sClaimed,
      bal: sonic.chronoBalanceHuman || '14,500 CHRONO',
      elig: sElig,
      alloc: sAlloc,
      spots: sSpots,
      txs: Number(sonic.txCount || 0),
      natBal: sonic.nativeBalanceFormatted || '0.0000 S',
    },
    {
      x: 612,
      title: 'KAIA MAINNET (CHAIN 8217  |  DRAGONSWAP V2)',
      contract: 'CHRONO: 0X3642...167A  |  DRAGONSWAP V2 LIQUID',
      claimed: kClaimed,
      bal: kaia.chronoBalanceHuman || '14,500 CHRONO',
      elig: kElig,
      alloc: kAlloc,
      spots: kSpots,
      txs: Number(kaia.txCount || 0),
      natBal: kaia.nativeBalanceFormatted || '0.0000 KAIA',
    },
  ];

  for (const c of cards) {
    fillRect(rgb, c.x, 224, 544, 296, 14, 22, 42);
    strokeRect(rgb, c.x, 224, 544, 296, 3, c.claimed || c.elig ? 32 : 124, c.claimed || c.elig ? 227 : 92, c.claimed || c.elig ? 149 : 255);
    drawText(rgb, c.title, c.x + 22, 246, 2, 24, 224, 217, 44);
    drawText(rgb, c.contract, c.x + 22, 274, 2, 160, 176, 218, 44);

    fillRect(rgb, c.x + 22, 308, 500, 74, c.claimed || c.elig ? 16 : 32, c.claimed || c.elig ? 56 : 26, c.claimed || c.elig ? 42 : 58);
    if (c.claimed) {
      drawText(rgb, 'CLAIMED GENESIS VANGUARD', c.x + 38, 324, 2, 32, 227, 149, 36);
      drawText(rgb, c.bal, c.x + 38, 350, 3, 255, 255, 255, 26);
    } else if (c.elig) {
      drawText(rgb, 'QUALIFIED ACTIVE WALLET (5X TIER)', c.x + 38, 324, 2, 32, 227, 149, 38);
      drawText(rgb, `${c.alloc.toLocaleString('en-US')} CHRONO READY`, c.x + 38, 350, 3, 255, 220, 80, 26);
    } else {
      drawText(rgb, 'PASTE ACTIVE 0X WALLET TO UNLOCK', c.x + 38, 324, 2, 255, 184, 48, 38);
      drawText(rgb, '12,500 - 15,000 CHRONO', c.x + 38, 350, 3, 255, 255, 255, 26);
    }

    drawText(rgb, `WALLET STATS: ${c.txs} TXS  |  BAL ${c.natBal}`, c.x + 22, 412, 2, 220, 230, 255, 42);
    drawText(rgb, `FOUNDING 5X SPOTS LEFT: ${c.spots} / 100`, c.x + 22, 444, 2, 255, 184, 48, 42);
    drawText(rgb, 'UNLOCK: 1 FREE 90S BOSS RAID + FOLLOW', c.x + 22, 476, 2, 32, 227, 149, 42);
  }

  fillRect(rgb, 44, 544, 1112, 48, 22, 18, 52);
  drawText(
    rgb,
    'CLAIM FREE AT CHRONORAID.COM/AIRDROP  |  JOIN CO-OP PACT FOR +2,500 $CHRONO + 2.025 KAIA/S POOL!',
    58,
    561,
    2,
    24,
    224,
    217,
    90
  );

  const rawScanlines = Buffer.alloc(HEIGHT * (1 + WIDTH * 3));
  for (let y = 0; y < HEIGHT; y++) {
    const rowOut = y * (1 + WIDTH * 3);
    rawScanlines[rowOut] = 0;
    rgb.copy(rawScanlines, rowOut + 1, y * WIDTH * 3, (y + 1) * WIDTH * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idatData = zlib.deflateSync(rawScanlines, { level: 3 });
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const outBuf = Buffer.concat([pngSig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idatData), pngChunk('IEND', Buffer.alloc(0))]);
  if (pngCache.size >= 64) pngCache.delete(pngCache.keys().next().value);
  pngCache.set(cacheKey, { ts: now, buf: outBuf });
  return outBuf;
}
