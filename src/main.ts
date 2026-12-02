import { app, BrowserWindow, ipcMain, globalShortcut, screen, IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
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
const THRESHOLD_WIDTH = 600;

// 실시간 탭 상태 기록용 전역 변수 (기본값 설정)
let savedTabs: string[] = ['https://www.google.com?hl=ko'];
let activeTabIndex: number = 0;

// 창 위치 및 크기 저장을 위한 설정 파일 경로
const stateFilePath = path.join(app.getPath('userData'), 'window-state.json');

// 저장된 창 상태 로드 함수
function loadWindowState() {
  try {
    if (fs.existsSync(stateFilePath)) {
      const data = fs.readFileSync(stateFilePath, 'utf8');
      const state = JSON.parse(data);
      console.log('Loaded window state:', state);
      
      // 저장된 탭 데이터 복원 (http/https 주소만 허용)
      if (Array.isArray(state.urls)) {
        const urls = state.urls.filter(isAllowedTabUrl);
        if (urls.length > 0) savedTabs = urls;
      }
      if (typeof state.activeTabIndex === 'number') {
        activeTabIndex = state.activeTabIndex;
      }
      // 저장된 투명도 복원
      if (typeof state.opacity === 'number') {
        savedOpacity = clampOpacity(state.opacity);
      }

      // 모니터 구성이 바뀌어 저장 위치가 화면 밖이면 위치는 버리고 크기만 쓴다
      if (typeof state.x === 'number' && typeof state.y === 'number' && !isOnSomeDisplay(state)) {
        delete state.x;
        delete state.y;
      }

      return state;
    }
  } catch (err) {
    console.error('Failed to load window state:', err);
  }
  return null;
}

// 창 상태 저장 함수
function saveWindowState() {
  if (!mainWindow) return;
  try {
    // 최소화·최대화 상태에서도 탭·투명도는 저장해야 하므로, 크기는 일반 상태 기준으로 기록
    const bounds = (mainWindow.isMinimized() || mainWindow.isMaximized())
      ? mainWindow.getNormalBounds()
      : mainWindow.getBounds();
    const state = {
      ...bounds,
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

function clampOpacity(value: number): number {
  return Math.min(1.0, Math.max(0.1, parseFloat(value.toFixed(2))));
}

function isAllowedTabUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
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

// 디바운스된 창 상태 저장 (resize/move 이벤트 폭주 방지)
let saveStateTimer: ReturnType<typeof setTimeout> | null = null;
function debouncedSaveWindowState() {
  if (saveStateTimer) clearTimeout(saveStateTimer);
  saveStateTimer = setTimeout(() => {
    saveWindowState();
    saveStateTimer = null;
  }, 300);
}

function createWindow() {
  const preloadPath = path.join(__dirname, 'preload.js');
  console.log('Creating window...');
  console.log('Preload path:', preloadPath);

  // 이전 위치와 크기 복구
  const savedState = loadWindowState();

  mainWindow = new BrowserWindow({
    x: savedState?.x ?? undefined,
    y: savedState?.y ?? undefined,
    width: savedState?.width ?? 800,
    height: savedState?.height ?? 600,
    minWidth: 320,
    minHeight: 200,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: preloadPath,
      webviewTag: true, // 멀티 탭 웹뷰 구동을 위해 필수 활성화
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  console.log('Window instance created. Loading Google...');

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  // 마우스 백(뒤로)/포워드(앞으로) 버튼 등 앱 커맨드 이벤트 리스너 추가
  mainWindow.on('app-command', (e, cmd) => {
    if (cmd === 'browser-backward') {
      mainWindow?.webContents.send('mouse-nav', 3);
    } else if (cmd === 'browser-forward') {
      mainWindow?.webContents.send('mouse-nav', 4);
    }
  });

  // 창이 닫히기 직전에 크기와 위치를 기록
  mainWindow.on('close', () => {
    saveWindowState();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // 최초 1회 크기 체크 수행
  handleResize();
  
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

  isUnderThreshold = under;

  // 일시 숨김 상태가 아닐 때만 OS 투명도 실시간 제어
  if (!isTempHidden) {
    if (under) {
      mainWindow.setOpacity(savedOpacity);
    } else {
      mainWindow.setOpacity(1.0);
    }
  }

  // 렌더러 프로세스로 실시간 크기 상태 브로드캐스트 전송
  mainWindow.webContents.send('status-update', {
    currentWidth,
    isUnderThreshold,
    opacity: savedOpacity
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
        opacity: savedOpacity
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
      opacity: savedOpacity
    });
  }
});

ipcMain.handle('get-initial-status', (event) => {
  if (!isFromShell(event)) return null;
  const defaultUrls = ['https://www.google.com?hl=ko'];
  const width = mainWindow ? mainWindow.getBounds().width : 800;
  return {
    currentWidth: width,
    isUnderThreshold: width < THRESHOLD_WIDTH,
    // 슬라이더에는 사용자가 정한 투명도를 보여 준다 (숨김 중 0.01이나 600px 이상 1.0이 아님)
    opacity: savedOpacity,
    urls: savedTabs.length > 0 ? savedTabs : defaultUrls,
    activeTabIndex: activeTabIndex
  };
});

ipcMain.on('update-tabs', (event, data: { urls?: unknown; activeIndex?: unknown }) => {
  if (!isFromShell(event) || !data) return;
  if (Array.isArray(data.urls)) {
    savedTabs = data.urls.filter(isAllowedTabUrl);
  }
  if (typeof data.activeIndex === 'number') {
    activeTabIndex = data.activeIndex;
  }
  // 종료 이벤트 없이 꺼져도(강제 종료 등) 탭 목록이 남도록 저장
  debouncedSaveWindowState();
});

ipcMain.on('toggle-temp-hide', () => {
  toggleTemporaryHide();
});

ipcMain.on('mouse-nav-event', (event, button: number) => {
  if (mainWindow) {
    mainWindow.webContents.send('mouse-nav', button);
  }
});

app.whenReady().then(() => {
  // 광고 차단기 활성화 (모든 웹뷰 세션에 적용)
  activateAdBlocker();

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

app.on('web-contents-created', (event, contents) => {
  // 웹뷰가 붙기 전에 보안 설정을 강제한다.
  // 셸 화면에 스크립트가 주입되더라도 nodeintegration 웹뷰나 임의 preload로 번지지 못하게 막는다.
  contents.on('will-attach-webview', (attachEvent, webPreferences, params) => {
    delete (webPreferences as { preloadURL?: string }).preloadURL;
    webPreferences.preload = path.join(__dirname, 'preload.js');
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    if (!isAllowedTabUrl(params.src)) {
      attachEvent.preventDefault();
    }
  });

  contents.setWindowOpenHandler((details) => {
    // 새 창 요청은 http/https 주소만 새 탭으로 연다 (file:// 등 로컬 경로 차단)
    if (mainWindow && isAllowedTabUrl(details.url)) {
      mainWindow.webContents.send('open-link-in-new-tab', details.url);
    }
    return { action: 'deny' };
  });

  // 모든 웹뷰 및 메인 창의 키보드 입력을 크로미움 기본 동작 실행 전에 가로채서 탭 단축키 매핑
  contents.on('before-input-event', (inputEvent, input) => {
    if (input.type === 'keyDown') {
      const isCtrl = input.control || input.meta;
      if (isCtrl) {
        const key = input.key.toLowerCase();

        // 1. Ctrl + W (탭 닫기)
        if (key === 'w') {
          inputEvent.preventDefault();
          if (mainWindow) {
            mainWindow.webContents.send('tab-shortcut-renderer', { action: 'close-current' });
          }
          return;
        }

        // 2. Ctrl + Tab / Ctrl + Shift + Tab (탭 전환)
        if (input.key === 'Tab') {
          inputEvent.preventDefault();
          if (mainWindow) {
            mainWindow.webContents.send('tab-shortcut-renderer', { action: 'switch-tab-nav', shift: input.shift });
          }
          return;
        }

        // 3. Ctrl + = 또는 Ctrl + + (줌 인)
        if (key === '=' || key === '+') {
          inputEvent.preventDefault();
          const currentZoom = contents.getZoomLevel();
          if (currentZoom < 9) {
            contents.setZoomLevel(currentZoom + 1);
          }
          return;
        }

        // 4. Ctrl + - (줌 아웃)
        if (key === '-') {
          inputEvent.preventDefault();
          const currentZoom = contents.getZoomLevel();
          if (currentZoom > -5) {
            contents.setZoomLevel(currentZoom - 1);
          }
          return;
        }

        // 5. Ctrl + 0 (줌 리셋)
        if (key === '0') {
          inputEvent.preventDefault();
          contents.setZoomLevel(0);
          return;
        }

        // 6. Ctrl + 1 ~ 9 (특정 인덱스 전환)
        if (input.key >= '1' && input.key <= '9') {
          inputEvent.preventDefault();
          const targetIdx = parseInt(input.key) - 1;
          if (mainWindow) {
            mainWindow.webContents.send('tab-shortcut-renderer', { action: 'switch-tab-index', index: targetIdx });
          }
          return;
        }

        // 7. Ctrl + Shift + , 또는 < (투명도 감소)
        if (input.shift && (input.key === ',' || input.key === '<')) {
          inputEvent.preventDefault();
          adjustOpacityMain('decrease');
          return;
        }

        // 8. Ctrl + Shift + . 또는 > (투명도 증가)
        if (input.shift && (input.key === '.' || input.key === '>')) {
          inputEvent.preventDefault();
          adjustOpacityMain('increase');
          return;
        }
      }
    }
  });
});
