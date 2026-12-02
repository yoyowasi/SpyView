import { session } from 'electron';

/**
 * 광고/트래커 차단 모듈
 * Electron의 webRequest API를 사용하여 알려진 광고·추적 도메인으로의
 * 네트워크 요청을 차단합니다. webview 태그도 기본 세션을 공유하므로
 * 별도 설정 없이 모든 탭에 자동 적용됩니다.
 */

// 차단 대상 광고/트래커 도메인 목록
const BLOCKED_DOMAINS: string[] = [
  // === Google Ads & Analytics ===
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'google-analytics.com',
  'googletagmanager.com',
  'googletagservices.com',
  'pagead2.googlesyndication.com',
  'adservice.google.com',
  'adservice.google.co.kr',

  // === Major Ad Networks ===
  'adnxs.com',
  'adsrvr.org',
  'advertising.com',
  'amazon-adsystem.com',
  'criteo.com',
  'criteo.net',
  'outbrain.com',
  'taboola.com',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'casalemedia.com',
  'indexexchange.com',
  'bidswitch.net',
  'sharethrough.com',
  'smartadserver.com',
  'yieldmo.com',
  'zedo.com',
  'media.net',
  'revcontent.com',
  'mgid.com',
  'adcolony.com',
  'admob.com',
  'mopub.com',
  'applovin.com',
  'unity3d.com',
  'inmobi.com',
  'smaato.net',
  'vungle.com',
  'ironsrc.com',
  'chartboost.com',

  // === Tracking & Analytics ===
  'facebook.net',
  'connect.facebook.net',
  'pixel.facebook.com',
  'analytics.twitter.com',
  'scorecardresearch.com',
  'quantserve.com',
  'bluekai.com',
  'demdex.net',
  'krxd.net',
  'exelator.com',
  'eyeota.net',
  'addthis.com',
  'sharethis.com',
  'hotjar.com',
  'mouseflow.com',
  'fullstory.com',
  'amplitude.com',
  'mixpanel.com',
  'segment.io',
  'segment.com',
  'branch.io',
  'adjust.com',
  'appsflyer.com',
  'kochava.com',
  'moatads.com',
  'doubleverify.com',
  'adsafeprotected.com',

  // === Pop-ups, Redirects & Malware ===
  'popads.net',
  'popcash.net',
  'propellerads.com',
  'trafficjunky.com',
  'exoclick.com',
  'juicyads.com',
  'clickadu.com',
  'hilltopads.net',

  // === Korean Ad Networks (국내 광고) ===
  'adfit.kakao.com',
  'adc.naver.com',
  'adcreative.naver.com',
  'adsearch.naver.com',
  'siape.veta.naver.com',
  'adimg.naver.com',
  'ads.coupang.com',
];

// 차단할 URL 패턴 (경로 기반)
const BLOCKED_URL_PATTERNS: RegExp[] = [
  /\/ads\//i,
  /\/adserver/i,
  /\/advert/i,
  /\/banner[_\-]?ad/i,
  /\/popunder/i,
  /\/tracking[_\-]?pixel/i,
  /\.gif\?.*(?:ad|track)/i,
];

/**
 * 주어진 URL이 차단 대상인지 확인
 */
function shouldBlock(url: string): boolean {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname;

    // 1. 도메인 매칭 (서브도메인 포함)
    for (const domain of BLOCKED_DOMAINS) {
      if (hostname === domain || hostname.endsWith('.' + domain)) {
        return true;
      }
    }

    // 카카오/다음 CDN은 광고 스크립트(/kas/)만 선별 차단
    if (hostname === 't1.daumcdn.net' && parsed.pathname.startsWith('/kas/')) {
      return true;
    }

    // 2. URL 패턴 매칭
    for (const pattern of BLOCKED_URL_PATTERNS) {
      if (pattern.test(parsed.pathname)) {
        return true;
      }
    }
  } catch {
    // URL 파싱 실패 시 차단하지 않음
  }

  return false;
}

/**
 * 광고 차단기를 기본 세션에 활성화
 * app.whenReady() 이후에 호출해야 합니다.
 */
export function activateAdBlocker(): void {
  let blockedCount = 0;

  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (details.resourceType !== 'mainFrame' && shouldBlock(details.url)) {
      blockedCount++;
      if (blockedCount % 50 === 0) {
        console.log(`[AdBlock] ${blockedCount}개 요청 차단됨`);
      }
      callback({ cancel: true });
    } else {
      callback({ cancel: false });
    }
  });

  console.log('[AdBlock] 광고 차단기 활성화 완료 (' + BLOCKED_DOMAINS.length + '개 도메인 등록)');
}
