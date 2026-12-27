/**
 * Pure-JS BigInt secp256k1 RFC-6979 Deterministic ECDSA Signer & Address Deriver.
 *
 * Produces canonical EIP-2 low-S `(v, r, s)` signatures accepted directly by
 * Solidity `ecrecover(digest, v, r, s)` in `ArenaVault.claimRaidReward(...)`.
 * Zero external npm dependencies (immune to supply-chain attacks).
 */

import crypto from 'node:crypto';
import { keccak256Bytes } from './keccak256.mjs';

const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const HALF_N = N >> 1n;
const GX = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const GY = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;

function mod(a, m = P) {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function modInv(a, m = P) {
  let [oldR, r] = [mod(a, m), m];
  let [oldS, s] = [1n, 0n];
  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  return mod(oldS, m);
}

function pointAdd(p1, p2) {
  if (!p1) return p2;
  if (!p2) return p1;
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  if (x1 === x2 && mod(y1 + y2) === 0n) return null;
  let lam;
  if (x1 === x2 && y1 === y2) {
    lam = mod(3n * x1 * x1 * modInv(2n * y1));
  } else {
    lam = mod((y2 - y1) * modInv(x2 - x1));
  }
  const x3 = mod(lam * lam - x1 - x2);
  const y3 = mod(lam * (x1 - x3) - y1);
  return [x3, y3];
}

function scalarMul(k, point = [GX, GY]) {
  let n = mod(k, N);
  let res = null;
  let addend = point;
  while (n > 0n) {
    if (n & 1n) res = pointAdd(res, addend);
    addend = pointAdd(addend, addend);
    n >>= 1n;
  }
  return res;
}

function rfc6979DeterministicK(msgHashBuf, privBuf) {
  let v = Buffer.alloc(32, 0x01);
  let k = Buffer.alloc(32, 0x00);
  const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

  k = hmac(k, Buffer.concat([v, Buffer.from([0x00]), privBuf, msgHashBuf]));
  v = hmac(k, v);
  k = hmac(k, Buffer.concat([v, Buffer.from([0x01]), privBuf, msgHashBuf]));
  v = hmac(k, v);

  while (true) {
    v = hmac(k, v);
    const cand = BigInt('0x' + v.toString('hex'));
    if (cand >= 1n && cand < N) return cand;
    k = hmac(k, Buffer.concat([v, Buffer.from([0x00])]));
    v = hmac(k, v);
  }
}

export function privateKeyToAddress(privKeyHex) {
  const clean = String(privKeyHex).trim().replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) throw new Error('INVALID_SECP256K1_PRIVATE_KEY');
  const d = BigInt('0x' + clean);
  if (d <= 0n || d >= N) throw new Error('SECP256K1_KEY_OUT_OF_RANGE');
  const [px, py] = scalarMul(d);
  const pubUncompressed = Buffer.concat([
    Buffer.from(px.toString(16).padStart(64, '0'), 'hex'),
    Buffer.from(py.toString(16).padStart(64, '0'), 'hex'),
  ]);
  const addrBytes = keccak256Bytes(pubUncompressed).slice(12);
  return '0x' + Buffer.from(addrBytes).toString('hex');
}

export function signDigestSecp256k1(digestHex, privKeyHex) {
  const cleanHash = String(digestHex).trim().replace(/^0x/, '');
  const cleanKey = String(privKeyHex).trim().replace(/^0x/, '');
  if (cleanHash.length !== 64 || cleanKey.length !== 64) {
    throw new Error('INVALID_DIGEST_OR_KEY_LENGTH');
  }
  const z = BigInt('0x' + cleanHash);
  const d = BigInt('0x' + cleanKey);
  const k = rfc6979DeterministicK(Buffer.from(cleanHash, 'hex'), Buffer.from(cleanKey, 'hex'));

  const [rx, ry] = scalarMul(k);
  const r = mod(rx, N);
  if (r === 0n) throw new Error('ECDSA_ZERO_R');

  let s = mod(modInv(k, N) * (z + r * d), N);
  if (s === 0n) throw new Error('ECDSA_ZERO_S');

  let recId = Number(ry & 1n);
  if (rx >= N) recId |= 2;

  // Enforce EIP-2 canonical low-S malleability protection
  if (s > HALF_N) {
    s = N - s;
    recId ^= 1;
  }

  return {
    v: 27 + (recId & 1),
    r: '0x' + r.toString(16).padStart(64, '0'),
    s: '0x' + s.toString(16).padStart(64, '0'),
    signer: privateKeyToAddress(privKeyHex),
  };
}
