const ADDRESSES = require('../helper/coreAssets.json')
const { sumTokensExport } = require('../helper/unwrapLPs')

const ARENA_VAULT = '0xf4bff9de75feae581ff663883915ef3fcb079f5b'

module.exports = {
  methodology: 'Counts native S and KAIA plus whitelisted stablecoins (Sonic Native USDC and Kaia Native USDT) escrowed inside ArenaVault.sol across Sonic (146) and Kaia (8217).',
  sonic: {
    tvl: sumTokensExport({
      owner: ARENA_VAULT,
      tokens: [ADDRESSES.null, '0x29219dd400f2Bf60E5a23d13Be72B486D4038894'],
    }),
  },
  klaytn: {
    tvl: sumTokensExport({
      owner: ARENA_VAULT,
      tokens: [ADDRESSES.null, '0xd077a400968890eacc75cdc901f0356c943e4fdb'],
    }),
  },
}
