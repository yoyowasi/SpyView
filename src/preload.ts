import { contextBridge, ipcRenderer } from 'electron';

// 캡처 단계에서 마우스 이벤트를 가로채 웹페이지 자체 스크립트에 의해 무시되지 않도록 처리
// 웹페이지가 스크립트로 만든 가짜 이벤트(isTrusted=false)는 무시한다.
// 그렇지 않으면 아무 사이트나 창 숨김·뒤로가기를 일으킬 수 있다.
window.addEventListener('contextmenu', (event: MouseEvent) => {
  if (!event.isTrusted) return;
  event.preventDefault();
  ipcRenderer.send('toggle-temp-hide');
}, true);

window.addEventListener('mouseup', (event: MouseEvent) => {
  if (!event.isTrusted) return;
  if (event.button === 3 || event.button === 4) {
    event.preventDefault();
    ipcRenderer.send('mouse-nav-event', event.button);
  }
}, true);

// 메인 셸(file://) 컨텍스트에서만 제어 브릿지 API 노출 (외부 웹사이트 노출 차단)
if (window.location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('electronAPI', {
    changeOpacity: (val: number) => ipcRenderer.send('change-opacity', val),
    onStatusUpdate: (callback: any) => {
      ipcRenderer.removeAllListeners('status-update');
      ipcRenderer.on('status-update', (_event, value) => callback(value));
    },
    getInitialStatus: () => ipcRenderer.invoke('get-initial-status'),
    onThemeUpdate: (callback: any) => {
      ipcRenderer.removeAllListeners('theme-update');
      ipcRenderer.on('theme-update', (_event, value) => callback(value));
    },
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
