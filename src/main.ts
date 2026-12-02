import { app, BrowserWindow, ipcMain, globalShortcut, session } from 'electron';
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

      if (typeof state.width === 'number' && typeof state.height === 'number') {
        lastNormalBounds = {
          x: typeof state.x === 'number' ? state.x : undefined,
          y: typeof state.y === 'number' ? state.y : undefined,
          width: state.width,
          height: state.height
        };
      }

      // 저장된 탭 데이터 복원
      if (state.urls && Array.isArray(state.urls) && state.urls.length > 0) {
        savedTabs = state.urls;
      }
      if (typeof state.activeTabIndex === 'number') {
        activeTabIndex = state.activeTabIndex;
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

    fs.writeFileSync(stateFilePath, JSON.stringify(state), 'utf8');
    console.log('Saved window state and tabs:', state);
  } catch (err) {
    console.error('Failed to save window state:', err);
  }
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

// IPC 통신 정의
ipcMain.on('change-opacity', (_event, newOpacity: number) => {
  savedOpacity = Math.min(1.0, Math.max(0.1, parseFloat(newOpacity.toFixed(2))));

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

ipcMain.handle('get-initial-status', () => {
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
    opacity: isTempHidden ? preHideOpacity : savedOpacity,
    urls: savedTabs.length > 0 ? savedTabs : defaultUrls,
    activeTabIndex: activeTabIndex,
    preloadPath: preloadUrl,
    defaultUserAgent: desktopUA
  };
});

ipcMain.on('update-tabs', (_event, data: { urls: string[], activeIndex: number }) => {
  if (data.urls && Array.isArray(data.urls)) {
    savedTabs = data.urls;
  }
  if (typeof data.activeIndex === 'number') {
    activeTabIndex = data.activeIndex;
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
  globalShortcut.register('CommandOrControl+Shift+H', () => {
    toggleTemporaryHide();
  });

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

  contents.setWindowOpenHandler((details) => {
    if (mainWindow && details.url && details.url !== 'about:blank') {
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
