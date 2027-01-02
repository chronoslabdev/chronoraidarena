/**
 * Pure-JS Ethereum Keccak-256 (0x01 padding) & Exact EIP-712 ArenaVault Digest Builder.
 * Zero external dependencies; bit-for-bit identical to Solidity `keccak256` in ArenaVault.sol.
 */

const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

const ROT = [
  [0n, 36n, 3n, 41n, 18n],
  [1n, 44n, 10n, 45n, 2n],
  [62n, 6n, 43n, 15n, 61n],
  [28n, 55n, 25n, 21n, 56n],
  [27n, 20n, 39n, 8n, 14n],
];

const MASK64 = 0xffffffffffffffffn;

function rol64(x, n) {
  if (n === 0n) return x & MASK64;
  return ((x << n) | (x >> (64n - n))) & MASK64;
}

export function keccak256Bytes(input) {
  const bytes = input instanceof Uint8Array ? input : Buffer.from(input);
  const rate = 136;
  const padLen = rate - (bytes.length % rate);
  const padded = new Uint8Array(bytes.length + padLen);
  padded.set(bytes);
  padded[bytes.length] = 0x01;
  padded[padded.length - 1] ^= 0x80;

  const S = Array.from({ length: 5 }, () => [0n, 0n, 0n, 0n, 0n]);
  const view = new DataView(padded.buffer);

  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < 17; i++) {
      const lo = BigInt(view.getUint32(off + i * 8, true));
      const hi = BigInt(view.getUint32(off + i * 8 + 4, true));
      S[i % 5][Math.floor(i / 5)] ^= (hi << 32n) | lo;
    }
    for (let r = 0; r < 24; r++) {
      const C = [0n, 0n, 0n, 0n, 0n];
      for (let x = 0; x < 5; x++) {
        C[x] = S[x][0] ^ S[x][1] ^ S[x][2] ^ S[x][3] ^ S[x][4];
      }
      const D = [0n, 0n, 0n, 0n, 0n];
      for (let x = 0; x < 5; x++) {
        D[x] = C[(x + 4) % 5] ^ rol64(C[(x + 1) % 5], 1n);
      }
      for (let x = 0; x < 5; x++) {
        for (let y = 0; y < 5; y++) {
          S[x][y] ^= D[x];
        }
      }
      const B = Array.from({ length: 5 }, () => [0n, 0n, 0n, 0n, 0n]);
      for (let x = 0; x < 5; x++) {
        for (let y = 0; y < 5; y++) {
          B[y][(2 * x + 3 * y) % 5] = rol64(S[x][y], ROT[x][y]);
        }
      }
      for (let x = 0; x < 5; x++) {
        for (let y = 0; y < 5; y++) {
          S[x][y] = B[x][y] ^ (~B[(x + 1) % 5][y] & B[(x + 2) % 5][y] & MASK64);
        }
      }
      S[0][0] ^= RC[r];
    }
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) {
    const lane = S[i % 5][Math.floor(i / 5)];
    outView.setUint32(i * 8, Number(lane & 0xffffffffn), true);
    outView.setUint32(i * 8 + 4, Number((lane >> 32n) & 0xffffffffn), true);
  }
  return out;
}

export function keccak256Hex(input) {
  return '0x' + Buffer.from(keccak256Bytes(input)).toString('hex');
}

function wordFromUint256(val) {
  return Buffer.from(BigInt(val).toString(16).padStart(64, '0'), 'hex');
}

function wordFromAddress(addr) {
  const clean = String(addr).toLowerCase().replace(/^0x/, '');
  return Buffer.from(clean.padStart(64, '0'), 'hex');
}

const DOMAIN_TYPEHASH = keccak256Bytes(
  Buffer.from('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)', 'utf8')
);
const NAME_HASH = keccak256Bytes(Buffer.from('ChronoRaidArena', 'utf8'));
const VERSION_HASH = keccak256Bytes(Buffer.from('1', 'utf8'));
const CLAIM_TYPEHASH = keccak256Bytes(
  Buffer.from('RewardClaim(uint256 raidDay,address player,address token,uint256 amount,uint256 nonce)', 'utf8')
);

export function computeArenaVaultEip712Digest({
  chainId,
  verifyingContract,
  raidDay,
  player,
  token = '0x0000000000000000000000000000000000000000',
  amountWei,
  nonce,
}) {
  const domainSeparator = keccak256Bytes(
    Buffer.concat([
      Buffer.from(DOMAIN_TYPEHASH),
      Buffer.from(NAME_HASH),
      Buffer.from(VERSION_HASH),
      wordFromUint256(chainId),
      wordFromAddress(verifyingContract),
    ])
  );

  const structHash = keccak256Bytes(
    Buffer.concat([
      Buffer.from(CLAIM_TYPEHASH),
      wordFromUint256(raidDay),
      wordFromAddress(player),
      wordFromAddress(token),
      wordFromUint256(amountWei),
      wordFromUint256(nonce),
    ])
  );

  const digest = keccak256Bytes(
    Buffer.concat([Buffer.from([0x19, 0x01]), Buffer.from(domainSeparator), Buffer.from(structHash)])
  );

  return {
    domainSeparator: '0x' + Buffer.from(domainSeparator).toString('hex'),
    structHash: '0x' + Buffer.from(structHash).toString('hex'),
    digest: '0x' + Buffer.from(digest).toString('hex'),
  };
}
