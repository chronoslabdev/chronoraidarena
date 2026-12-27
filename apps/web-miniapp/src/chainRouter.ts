/**
 * Invisible Multichain Router (Kaia + Sonic)
 *
 * Routes players transparently at login without ever showing network switchers,
 * RPC configs, or seed-phrase dialogs:
 *  - Inside LINE Messenger or KR/JP/TW/TH/VN mobile locale -> Kaia (Native Fee Delegation)
 *  - Global Web / Telegram / Passkey -> Sonic (EIP-7702 / ERC-4337 Smart Account + Session Keys)
 */

export type TargetChainKey = 'kaia' | 'sonic';

export interface ChainRouteConfig {
  chainKey: TargetChainKey;
  chainId: number;
  displayName: string;
  rpcUrl: string;
  authProvider: 'line-mini-dapp-sdk' | 'sonic-passkey-smart-account';
  gasStrategy: 'kaia-native-fee-delegation' | 'sonic-aa-paymaster-feem';
  supportedTokens: readonly string[];
  maxSponsoredOnboardingMoves: number;
}

export const CHAIN_ROUTES: Record<TargetChainKey, ChainRouteConfig> = {
  kaia: {
    chainKey: 'kaia',
    chainId: 8217, // Kaia Mainnet (1001 for Kairos Testnet)
    displayName: 'Instant Social Play',
    rpcUrl: 'https://public-en.node.kaia.io',
    authProvider: 'line-mini-dapp-sdk',
    gasStrategy: 'kaia-native-fee-delegation',
    supportedTokens: ['KAIA', 'USDT'],
    maxSponsoredOnboardingMoves: 5,
  },
  sonic: {
    chainKey: 'sonic',
    chainId: 146, // Sonic Mainnet (57054 for Blaze Testnet)
    displayName: 'Instant Passkey Play',
    rpcUrl: 'https://rpc.soniclabs.com',
    authProvider: 'sonic-passkey-smart-account',
    gasStrategy: 'sonic-aa-paymaster-feem',
    supportedTokens: ['S', 'USDC'],
    maxSponsoredOnboardingMoves: 5,
  },
};

const KAIA_FIRST_LOCALES = ['ko', 'ja', 'th', 'zh-tw', 'vi'];

export function resolveTransparentChain(context: {
  userAgent: string;
  acceptLanguage: string;
  isLineWebView?: boolean;
}): ChainRouteConfig {
  const ua = context.userAgent.toLowerCase();
  const lang = context.acceptLanguage.toLowerCase();

  if (context.isLineWebView || ua.includes('line/')) {
    return CHAIN_ROUTES.kaia;
  }

  const prefersKaiaLocale = KAIA_FIRST_LOCALES.some((prefix) =>
    lang.startsWith(prefix)
  );
  if (prefersKaiaLocale) {
    return CHAIN_ROUTES.kaia;
  }

  return CHAIN_ROUTES.sonic;
}
