import { contextBridge, ipcRenderer } from 'electron';

// 이 preload는 앱 셸(index.html, file://)과 모든 탭의 웹페이지에 함께 로드된다.
// 우클릭 숨김·마우스 4/5번 버튼은 어디서나 동작해야 하지만,
// 앱 상태를 바꾸는 electronAPI는 셸에만 노출한다 (메인 프로세스도 발신자를 다시 확인함).
const isShell = location.protocol === 'file:';

window.addEventListener('DOMContentLoaded', () => {
  // 1. 마우스 단축키 감지 (우클릭)
  window.addEventListener('contextmenu', (event: MouseEvent) => {
    event.preventDefault();
    ipcRenderer.send('toggle-temp-hide');
  });

  // 2. 마우스 4/5번(뒤로/앞으로) 버튼 감지 및 메인 전달
  window.addEventListener('mouseup', (event: MouseEvent) => {
    if (event.button === 3 || event.button === 4) {
      ipcRenderer.send('mouse-nav-event', event.button);
    }
  });
});

if (isShell) {
  contextBridge.exposeInMainWorld('electronAPI', {
    changeOpacity: (val: number) => ipcRenderer.send('change-opacity', val),
    onStatusUpdate: (callback: any) => {
      ipcRenderer.removeAllListeners('status-update');
      ipcRenderer.on('status-update', (_event, value) => callback(value));
    },
    getInitialStatus: () => ipcRenderer.invoke('get-initial-status'),
    toggleTempHide: () => ipcRenderer.send('toggle-temp-hide'),
    updateTabs: (data: { urls: string[], activeIndex: number }) => ipcRenderer.send('update-tabs', data),
    onMouseNav: (callback: any) => {
      ipcRenderer.removeAllListeners('mouse-nav');
      ipcRenderer.on('mouse-nav', (_event, button) => callback(button));
    },
    onOpenLinkInNewTab: (callback: any) => {
      ipcRenderer.removeAllListeners('open-link-in-new-tab');
      ipcRenderer.on('open-link-in-new-tab', (_event, url) => callback(url));
    },
    onTabShortcut: (callback: any) => {
      ipcRenderer.removeAllListeners('tab-shortcut-renderer');
      ipcRenderer.on('tab-shortcut-renderer', (_event, value) => callback(value));
    }
  });
}
