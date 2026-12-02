import { app, BrowserWindow, ipcMain, globalShortcut, session, screen, IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { pathToFileURL } from 'url';
import { activateAdBlocker } from './adblock';

// 앱 로케일 및 웹 요청 언어 헤더를 한국어로 강제 설정
app.commandLine.appendSwitch('lang', 'ko-KR');

// 전역 에러 핸들러 등록
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception in main process:', error);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

console.log('Main process started.');

// 한 번에 하나만 실행한다. 두 개가 뜨면 같은 설정 파일을 서로 덮어쓰고 Ctrl+Shift+H도 충돌한다.
// 이미 실행 중이면 이 프로세스는 창을 만들지 않고 바로 끝나고, 기존 창이 앞으로 온다(second-instance).
const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) {
  console.log('SpyView is already running. Exiting this instance.');
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let savedOpacity: number = 0.5; // 기본 설정 불투명도 (50%)
let isUnderThreshold: boolean = false;
let isTempHidden: boolean = false;
let preHideOpacity: number = 0.5;
let lastMouseNavTime: number = 0;
let defaultUserAgent: string = '';
const THRESHOLD_WIDTH = 600;
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1';

// 실시간 탭 및 창 기본 크기 상태 기록용 전역 변수
let savedTabs: string[] = ['https://www.google.com?hl=ko'];
let activeTabIndex: number = 0;
let lastNormalBounds: { x?: number; y?: number; width: number; height: number } = {
  width: 800,
  height: 600
};

// 창 위치 및 크기 저장을 위한 설정 파일 경로
const stateFilePath = path.join(app.getPath('userData'), 'window-state.json');

// 저장된 창 상태 로드 함수
function loadWindowState() {
  try {
    if (fs.existsSync(stateFilePath)) {
      const data = fs.readFileSync(stateFilePath, 'utf8');
      const state = JSON.parse(data);
      console.log('Loaded window state:', state);

      // 모니터 구성이 바뀌어 저장 위치가 화면 밖이면 위치는 버리고 크기만 쓴다
      if (typeof state.x === 'number' && typeof state.y === 'number' && !isOnSomeDisplay(state)) {
        delete state.x;
        delete state.y;
      }

      if (typeof state.width === 'number' && typeof state.height === 'number') {
        lastNormalBounds = {
          x: typeof state.x === 'number' ? state.x : undefined,
          y: typeof state.y === 'number' ? state.y : undefined,
          width: state.width,
          height: state.height
        };
      }

      // 저장된 탭 데이터 복원 (http/https 주소만, 활성 탭 번호도 함께 보정)
      if (Array.isArray(state.urls)) {
        const filtered = filterTabs(state.urls, typeof state.activeTabIndex === 'number' ? state.activeTabIndex : 0);
        if (filtered.urls.length > 0) {
          savedTabs = filtered.urls;
          activeTabIndex = filtered.activeIndex;
        }
      }
      // 저장된 투명도 복원
      if (typeof state.opacity === 'number') {
        savedOpacity = Math.min(1.0, Math.max(0.1, state.opacity));
      }

      return state;
    }
  } catch (err) {
    console.error('Failed to load window state:', err);
  }
  return null;
}

// 창 상태 저장 함수 (최대화/최소화 상태에서도 탭·투명도는 유지하고 이전 일반 창 크기를 보존)
function saveWindowState() {
  if (!mainWindow) return;
  try {
    if (!mainWindow.isMinimized() && !mainWindow.isMaximized()) {
      lastNormalBounds = mainWindow.getBounds();
    }

    const state = {
      ...lastNormalBounds,
      urls: savedTabs,
      activeTabIndex: activeTabIndex,
      opacity: savedOpacity
    };

    // 임시 파일에 다 쓴 뒤 바꿔치기한다. 쓰는 도중 강제 종료돼도 기존 파일이 깨지지 않는다.
    const json = JSON.stringify(state);
    const tmpPath = stateFilePath + '.tmp';
    fs.writeFileSync(tmpPath, json, 'utf8');
    try {
      fs.renameSync(tmpPath, stateFilePath);
    } catch (renameErr) {
      // 백신·OneDrive 등이 대상 파일을 잡고 있으면 Windows에서 rename이 실패한다.
      // 이번 저장분을 잃지 않도록 대상 파일에 직접 쓴다.
      console.warn('State file rename failed, writing directly:', renameErr);
      fs.writeFileSync(stateFilePath, json, 'utf8');
      fs.rmSync(tmpPath, { force: true });
    }
    console.log('Saved window state and tabs:', state);
  } catch (err) {
    console.error('Failed to save window state:', err);
  }
}

function clampOpacity(value: number): number {
  return Math.min(1.0, Math.max(0.1, parseFloat(value.toFixed(2))));
}

function isAllowedTabUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

// 허용되지 않는 주소를 빼면서 활성 탭 번호도 남은 목록 기준으로 다시 맞춘다.
// 활성 탭이 빠지면 그 앞에 남은 탭(없으면 첫 탭)을 활성으로 한다.
function filterTabs(urls: unknown[], activeIndex: number): { urls: string[]; activeIndex: number } {
  const kept: string[] = [];
  let newActive = 0;
  urls.forEach((url, i) => {
    if (!isAllowedTabUrl(url)) return;
    if (i <= activeIndex) newActive = kept.length;
    kept.push(url);
  });
  return { urls: kept, activeIndex: kept.length > 0 ? Math.min(newActive, kept.length - 1) : 0 };
}

// 창의 제목줄 일부라도 어느 모니터의 작업 영역 안에 있는지 확인
function isOnSomeDisplay(b: { x: number; y: number; width?: number }): boolean {
  const width = b.width ?? 800;
  return screen.getAllDisplays().some(({ workArea: wa }) =>
    b.x + width - 100 > wa.x &&
    b.x + 100 < wa.x + wa.width &&
    b.y >= wa.y - 10 &&
    b.y + 30 < wa.y + wa.height
  );
}

// 투명도·탭 목록처럼 앱 상태를 바꾸는 IPC는 앱 셸(메인 창)에서 온 것만 받는다.
// 웹뷰 안의 일반 웹페이지도 같은 preload를 쓰므로 발신자를 확인해야 한다.
function isFromShell(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return !!mainWindow && event.sender === mainWindow.webContents;
}

// 디바운스된 창 상태 저장 (resize/move/tab 이벤트 폭주 방지)
let saveStateTimer: ReturnType<typeof setTimeout> | null = null;
function debouncedSaveWindowState() {
  if (saveStateTimer) clearTimeout(saveStateTimer);
  saveStateTimer = setTimeout(() => {
    saveWindowState();
    saveStateTimer = null;
  }, 300);
}

// 마우스 4/5번 버튼 중복 발생 방지 브로드캐스트
function sendMouseNav(button: number) {
  const now = Date.now();
  if (now - lastMouseNavTime < 100) return;
  lastMouseNavTime = now;
  mainWindow?.webContents.send('mouse-nav', button);
}

function createWindow() {
  const preloadPath = path.join(__dirname, 'preload.js');
  console.log('Creating window...');
  console.log('Preload path:', preloadPath);

  // 이전 위치와 크기 복구
  const savedState = loadWindowState();
  const initialWidth = savedState?.width ?? 800;
  isUnderThreshold = initialWidth < THRESHOLD_WIDTH;

  if (!defaultUserAgent) {
    defaultUserAgent = session.defaultSession.getUserAgent();
  }
  session.defaultSession.setUserAgent(isUnderThreshold ? MOBILE_UA : defaultUserAgent);

  mainWindow = new BrowserWindow({
    x: savedState?.x ?? undefined,
    y: savedState?.y ?? undefined,
    width: initialWidth,
    height: savedState?.height ?? 600,
    minWidth: 320,
    minHeight: 200,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: preloadPath,
      webviewTag: true, // 멀티 탭 웹뷰 구동을 위해 필수 활성화
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.setMenuBarVisibility(false);

  // 최초 1회 크기 및 투명도 체크 수행 (index.html 로드 전 선적용)
  handleResize();

  console.log('Window instance created. Loading Google...');

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  // 마우스 백(뒤로)/포워드(앞으로) 버튼 등 앱 커맨드 이벤트 리스너 추가
  mainWindow.on('app-command', (e, cmd) => {
    if (cmd === 'browser-backward') {
      e.preventDefault();
      sendMouseNav(3);
    } else if (cmd === 'browser-forward') {
      e.preventDefault();
      sendMouseNav(4);
    }
  });

  // 창이 닫히기 직전에 크기와 위치를 기록
  mainWindow.on('close', () => {
    if (saveStateTimer) {
      clearTimeout(saveStateTimer);
      saveStateTimer = null;
    }
    saveWindowState();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // 창 크기 변경 시 투명도 조건 감지 및 창 상태 저장 리스너
  mainWindow.on('resize', () => {
    handleResize();
    debouncedSaveWindowState();
  });

  mainWindow.on('move', () => {
    debouncedSaveWindowState();
  });

  // 기동 시 포커스를 확실히 잡아줌
  mainWindow.focus();
}

function handleResize() {
  if (!mainWindow) return;

  const bounds = mainWindow.getBounds();
  const currentWidth = bounds.width;
  const under = currentWidth < THRESHOLD_WIDTH;

  if (isUnderThreshold !== under) {
    isUnderThreshold = under;
    if (defaultUserAgent) {
      session.defaultSession.setUserAgent(under ? MOBILE_UA : defaultUserAgent);
    }
  } else {
    isUnderThreshold = under;
  }

  // 일시 숨김 상태가 아닐 때만 OS 투명도 실시간 제어
  if (!isTempHidden) {
    if (under) {
      mainWindow.setOpacity(savedOpacity);
    } else {
      mainWindow.setOpacity(1.0);
    }
  }

  // 렌더러 프로세스로 실시간 크기 상태 브로드캐스트 전송 (리사이즈 시에는 투명도 OSD 미표시)
  mainWindow.webContents.send('status-update', {
    currentWidth,
    isUnderThreshold,
    opacity: savedOpacity,
    showOsd: false
  });
}

// 투명도 증감 제어 전역 헬퍼 함수
function adjustOpacityMain(direction: 'increase' | 'decrease') {
  let newOpacity = savedOpacity;
  if (direction === 'increase') {
    newOpacity = Math.min(1.0, parseFloat((savedOpacity + 0.1).toFixed(2)));
  } else {
    newOpacity = Math.max(0.1, parseFloat((savedOpacity - 0.1).toFixed(2)));
  }

  if (newOpacity !== savedOpacity) {
    savedOpacity = newOpacity;

    // 현재 투명도 임계점(600px 미만) 조건에 맞으면 창 투명도 즉시 업데이트
    if (mainWindow && isUnderThreshold && !isTempHidden) {
      mainWindow.setOpacity(savedOpacity);
    }

    // 렌더러에 상태 업데이트 전송 (슬라이더 및 OSD 갱신용)
    if (mainWindow) {
      const bounds = mainWindow.getBounds();
      mainWindow.webContents.send('status-update', {
        currentWidth: bounds.width,
        isUnderThreshold,
        opacity: savedOpacity,
        showOsd: true
      });
    }

    // 설정 파일에 즉시 영구 저장
    saveWindowState();
  }
}

// 일시적 숨기기 / 다시 보이기 토글 핵심 기능
function toggleTemporaryHide() {
  if (!mainWindow) return;

  if (!isTempHidden) {
    // 숨기기: 현재 투명도 상태를 기억하고 0.01로 투명화 (사용자가 클릭 이벤트는 보존 가능하게 함)
    preHideOpacity = isUnderThreshold ? savedOpacity : 1.0;
    mainWindow.setOpacity(0.01);
    isTempHidden = true;
    console.log('Window temporarily hidden (opacity set to 0.01)');
  } else {
    // 다시 보이기: 기억된 이전 투명도로 복원
    mainWindow.setOpacity(preHideOpacity);
    isTempHidden = false;
    console.log('Window restored to opacity:', preHideOpacity);
  }
}

// 이미 떠 있는 창을 앞으로 가져온다.
// 숨김(투명도 0.01) 상태는 사용자가 일부러 숨긴 것이므로 풀지 않는다 (2026-12-02 사용자 결정).
function focusExistingWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
  console.log('Second instance launched: focused existing window (hidden kept:', isTempHidden, ')');
}

app.on('second-instance', () => {
  focusExistingWindow();
});

// IPC 통신 정의
ipcMain.on('change-opacity', (event, newOpacity: unknown) => {
  if (!isFromShell(event) || typeof newOpacity !== 'number' || !Number.isFinite(newOpacity)) return;
  savedOpacity = clampOpacity(newOpacity);

  if (mainWindow && isUnderThreshold && !isTempHidden) {
    mainWindow.setOpacity(savedOpacity);
  }

  // 변경된 수치를 렌더러에 다시 동기화
  if (mainWindow) {
    const bounds = mainWindow.getBounds();
    mainWindow.webContents.send('status-update', {
      currentWidth: bounds.width,
      isUnderThreshold,
      opacity: savedOpacity,
      showOsd: true
    });
  }

  debouncedSaveWindowState();
});

ipcMain.handle('get-initial-status', (event) => {
  if (!isFromShell(event)) return null;
  const defaultUrls = ['https://www.google.com?hl=ko'];
  // <webview preload="...">는 반드시 file:// 프로토콜 URL이어야 동작함
  const preloadUrl = pathToFileURL(path.join(__dirname, 'preload.js')).href;
  const desktopUA = defaultUserAgent || session.defaultSession.getUserAgent();

  if (!mainWindow) {
    return {
      currentWidth: 800,
      isUnderThreshold: false,
      opacity: savedOpacity,
      urls: savedTabs.length > 0 ? savedTabs : defaultUrls,
      activeTabIndex: activeTabIndex,
      preloadPath: preloadUrl,
      defaultUserAgent: desktopUA
    };
  }
  const bounds = mainWindow.getBounds();
  return {
    currentWidth: bounds.width,
    isUnderThreshold: bounds.width < THRESHOLD_WIDTH,
    // 슬라이더에는 사용자가 정한 투명도를 보여 준다 (숨김 중이어도 600px 이상의 1.0이 아님)
    opacity: savedOpacity,
    urls: savedTabs.length > 0 ? savedTabs : defaultUrls,
    activeTabIndex: activeTabIndex,
    preloadPath: preloadUrl,
    defaultUserAgent: desktopUA
  };
});

ipcMain.on('update-tabs', (event, data: { urls?: unknown; activeIndex?: unknown }) => {
  if (!isFromShell(event) || !data) return;
  if (Array.isArray(data.urls)) {
    const filtered = filterTabs(data.urls, typeof data.activeIndex === 'number' ? data.activeIndex : 0);
    savedTabs = filtered.urls;
    activeTabIndex = filtered.activeIndex;
  }
  debouncedSaveWindowState();
});

ipcMain.on('toggle-temp-hide', () => {
  toggleTemporaryHide();
});

ipcMain.on('mouse-nav-event', (_event, button: number) => {
  sendMouseNav(button);
});

app.whenReady().then(() => {
  // 두 번째 실행 프로세스는 종료 중이므로 창·광고 차단기·단축키를 만들지 않는다
  if (!hasInstanceLock) return;

  // 광고 차단기 활성화 (모든 웹뷰 세션에 적용)
  activateAdBlocker();

  // 창 너비(<600px 여부)에 맞춰 User-Agent 및 Client Hints(Sec-CH-UA-Mobile) 헤더를 실시간 동기화
  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    if (details.url.startsWith('http')) {
      for (const key of Object.keys(details.requestHeaders)) {
        const lower = key.toLowerCase();
        if (lower === 'user-agent' || lower.startsWith('sec-ch-ua')) {
          delete details.requestHeaders[key];
        }
      }
      if (isUnderThreshold) {
        details.requestHeaders['User-Agent'] = MOBILE_UA;
        details.requestHeaders['Sec-CH-UA-Mobile'] = '?1';
        details.requestHeaders['Sec-CH-UA-Platform'] = '"iOS"';
      } else if (defaultUserAgent) {
        details.requestHeaders['User-Agent'] = defaultUserAgent;
        details.requestHeaders['Sec-CH-UA-Mobile'] = '?0';
        details.requestHeaders['Sec-CH-UA-Platform'] = '"Windows"';
      }
    }
    callback({ requestHeaders: details.requestHeaders });
  });

  createWindow();

  // 안전 보조 장치: Ctrl+Shift+H를 통해 전역에서도 창의 숨김/보이기를 강제 토글할 수 있게 보완
  const registered = globalShortcut.register('CommandOrControl+Shift+H', () => {
    toggleTemporaryHide();
  });
  if (!registered) {
    console.warn('Ctrl+Shift+H 전역 단축키 등록 실패 (다른 프로그램이 사용 중일 수 있음)');
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('will-quit', () => {
  // 등록된 OS 전역 단축키 해제
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'webview') {
    contents.setUserAgent(isUnderThreshold ? MOBILE_UA : (defaultUserAgent || contents.getUserAgent()));
  }

  // 웹뷰가 붙기 전에 보안 설정을 강제한다.
  // 셸 화면에 스크립트가 주입되더라도 nodeintegration 웹뷰나 임의 preload로 번지지 못하게 막는다.
  contents.on('will-attach-webview', (attachEvent, webPreferences, params) => {
    delete (webPreferences as { preloadURL?: string }).preloadURL;
    webPreferences.preload = path.join(__dirname, 'preload.js');
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.webSecurity = true;
    webPreferences.allowRunningInsecureContent = false;
    webPreferences.experimentalFeatures = false;
    if (!isAllowedTabUrl(params.src)) {
      attachEvent.preventDefault();
    }
  });

  // 앱 셸은 index.html 밖으로 이동하지 못하게 하고(파일 끌어다 놓기 등),
  // 웹뷰 탭은 http/https 주소로만 이동하게 한다.
  // 보안 구조가 "file: 페이지 = 앱 셸"을 전제로 하므로 이 전제를 지킨다.
  contents.on('will-navigate', (navEvent, url) => {
    if (contents.getType() !== 'webview' || !isAllowedTabUrl(url)) {
      navEvent.preventDefault();
    }
  });

  // 새 창 요청은 http/https 주소만 새 탭으로 연다 (file:// 등 로컬 경로 차단)
  contents.setWindowOpenHandler((details) => {
    if (mainWindow && isAllowedTabUrl(details.url)) {
      mainWindow.webContents.send('open-link-in-new-tab', details.url);
    }
    return { action: 'deny' };
  });

  // 모든 웹뷰 및 메인 창의 키보드 입력을 크로미움 기본 동작 실행 전에 가로채서 탭 단축키 매핑
  contents.on('before-input-event', (inputEvent, input) => {
    if (input.type !== 'keyDown') return;

    // F5: 현재 활성 탭 새로고침 (메인 창 전체가 리로드되는 것 방지)
    if (input.key === 'F5') {
      inputEvent.preventDefault();
      mainWindow?.webContents.send('tab-shortcut-renderer', { action: 'reload-tab' });
      return;
    }

    const isCtrl = input.control || input.meta;
    if (!isCtrl) return;

    const key = input.key.toLowerCase();
    const code = input.code;

    // 1. Ctrl + W (탭 닫기 - 한글 입력 상태에서도 동작하도록 code 병행 체크)
    if (key === 'w' || code === 'KeyW') {
      inputEvent.preventDefault();
      mainWindow?.webContents.send('tab-shortcut-renderer', { action: 'close-current' });
      return;
    }

    // 2. Ctrl + T (새 탭 열기)
    if (key === 't' || code === 'KeyT') {
      inputEvent.preventDefault();
      mainWindow?.webContents.send('tab-shortcut-renderer', { action: 'new-tab' });
      return;
    }

    // 3. Ctrl + R (현재 탭 새로고침)
    if (key === 'r' || code === 'KeyR') {
      inputEvent.preventDefault();
      mainWindow?.webContents.send('tab-shortcut-renderer', { action: 'reload-tab' });
      return;
    }

    // 4. Ctrl + L (주소창 포커스)
    if (key === 'l' || code === 'KeyL') {
      inputEvent.preventDefault();
      mainWindow?.webContents.send('tab-shortcut-renderer', { action: 'focus-address' });
      return;
    }

    // 5. Ctrl + Tab / Ctrl + Shift + Tab (탭 전환)
    if (input.key === 'Tab' || code === 'Tab') {
      inputEvent.preventDefault();
      mainWindow?.webContents.send('tab-shortcut-renderer', { action: 'switch-tab-nav', shift: input.shift });
      return;
    }

    // 6. Ctrl + = 또는 Ctrl + + (활성 웹뷰 줌 인 - 상단 툴바가 확대되는 버그 방지)
    if (key === '=' || key === '+' || code === 'Equal' || code === 'NumpadAdd') {
      inputEvent.preventDefault();
      mainWindow?.webContents.send('tab-shortcut-renderer', { action: 'zoom-in' });
      return;
    }

    // 7. Ctrl + - (활성 웹뷰 줌 아웃)
    if (key === '-' || code === 'Minus' || code === 'NumpadSubtract') {
      inputEvent.preventDefault();
      mainWindow?.webContents.send('tab-shortcut-renderer', { action: 'zoom-out' });
      return;
    }

    // 8. Ctrl + 0 (활성 웹뷰 줌 리셋)
    if (key === '0' || code === 'Digit0' || code === 'Numpad0') {
      inputEvent.preventDefault();
      mainWindow?.webContents.send('tab-shortcut-renderer', { action: 'zoom-reset' });
      return;
    }

    // 9. Ctrl + 1 ~ 9 (특정 인덱스 전환)
    if ((input.key >= '1' && input.key <= '9') || /^Digit[1-9]$/.test(code)) {
      inputEvent.preventDefault();
      const digit = /^Digit[1-9]$/.test(code) ? parseInt(code.replace('Digit', ''), 10) : parseInt(input.key, 10);
      mainWindow?.webContents.send('tab-shortcut-renderer', { action: 'switch-tab-index', index: digit - 1 });
      return;
    }

    // 10. Ctrl + Shift + , 또는 < (투명도 감소)
    if (input.shift && (input.key === ',' || input.key === '<' || code === 'Comma')) {
      inputEvent.preventDefault();
      adjustOpacityMain('decrease');
      return;
    }

    // 11. Ctrl + Shift + . 또는 > (투명도 증가)
    if (input.shift && (input.key === '.' || input.key === '>' || code === 'Period')) {
      inputEvent.preventDefault();
      adjustOpacityMain('increase');
      return;
    }
  });
});
