import test from 'node:test';
import assert from 'node:assert/strict';

// Pure JS mirror check of transparent Kaia vs Sonic routing rules
const KAIA_LOCALES = ['ko', 'ja', 'th', 'zh-tw', 'vi'];
function routePlayer({ userAgent, acceptLanguage, isLineWebView = false }) {
  if (isLineWebView || userAgent.toLowerCase().includes('line/')) return 'kaia';
  if (KAIA_LOCALES.some((p) => acceptLanguage.toLowerCase().startsWith(p))) return 'kaia';
  return 'sonic';
}

test('routes LINE Messenger WebView transparently to Kaia', () => {
  assert.equal(
    routePlayer({ userAgent: 'Mozilla/5.0 Mobile LINE/14.5.0', acceptLanguage: 'en-US' }),
    'kaia'
  );
});

test('routes Korean, Japanese, and Vietnamese mobile browsers to Kaia', () => {
  assert.equal(routePlayer({ userAgent: 'Mozilla/5.0', acceptLanguage: 'ko-KR' }), 'kaia');
  assert.equal(routePlayer({ userAgent: 'Mozilla/5.0', acceptLanguage: 'ja-JP' }), 'kaia');
  assert.equal(routePlayer({ userAgent: 'Mozilla/5.0', acceptLanguage: 'vi-VN' }), 'kaia');
});

test('routes global web and Telegram users transparently to Sonic', () => {
  assert.equal(routePlayer({ userAgent: 'Mozilla/5.0', acceptLanguage: 'en-US' }), 'sonic');
  assert.equal(routePlayer({ userAgent: 'Mozilla/5.0', acceptLanguage: 'es-ES' }), 'sonic');
});
