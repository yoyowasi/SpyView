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
  // t1.daumcdn.net 은 다음·티스토리 일반 리소스도 쓰므로 도메인 전체가 아닌
  // AdFit 스크립트 경로(/kas/)만 BLOCKED_URL_PATTERNS 에서 막는다
  'adc.naver.com',
  'adcreative.naver.com',
  'adsearch.naver.com',
  'siape.veta.naver.com',
  'adimg.naver.com',
  'coupangcdn.com',
  'ads.coupang.com',
];

// 차단할 URL 패턴 (경로 기반)
const BLOCKED_URL_PATTERNS: RegExp[] = [
  /\/ads\//i,
  /\/ad\//i,
  /\/adserver/i,
  /\/advert/i,
  /\/banner[_\-]?ad/i,
  /\/popunder/i,
  /\/tracking[_\-]?pixel/i,
  /\.gif\?.*(?:ad|track)/i,
];

// 특정 호스트에서만 경로로 막는 규칙
const BLOCKED_HOST_PATHS: { host: string; path: RegExp }[] = [
  { host: 't1.daumcdn.net', path: /^\/kas\// }, // 카카오 AdFit SDK
];

/**
 * 주어진 URL이 차단 대상인지 확인
 */
function shouldBlock(url: string, checkPathPatterns = true): boolean {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname;

    // 1. 도메인 매칭 (서브도메인 포함)
    for (const domain of BLOCKED_DOMAINS) {
      if (hostname === domain || hostname.endsWith('.' + domain)) {
        return true;
      }
    }

    // 2. 호스트별 경로 매칭
    for (const rule of BLOCKED_HOST_PATHS) {
      if (hostname === rule.host && rule.path.test(parsed.pathname)) {
        return true;
      }
    }

    // 3. URL 패턴 매칭
    if (checkPathPatterns) {
      for (const pattern of BLOCKED_URL_PATTERNS) {
        if (pattern.test(parsed.pathname)) {
          return true;
        }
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
    // 페이지 이동(mainFrame)에는 경로 패턴을 적용하지 않는다.
    // 적용하면 주소에 /ad/ 가 들어간 일반 페이지를 열 수 없다. 광고 도메인 팝업은 계속 막는다.
    const isPageNavigation = details.resourceType === 'mainFrame';
    if (shouldBlock(details.url, !isPageNavigation)) {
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
