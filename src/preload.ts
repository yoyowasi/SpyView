import { contextBridge, ipcRenderer } from 'electron';

// 구글 등 웹페이지가 로드되었을 때 마우스 이벤트를 주입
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

// 렌더러 컨텍스트에 안전한 브릿지 API 노출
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
