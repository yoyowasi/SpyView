interface StatusData {
  currentWidth: number;
  isUnderThreshold: boolean;
  opacity: number;
}

interface InitialStatus extends StatusData {
  urls: string[];
  activeTabIndex: number;
  preloadPath: string;
}

interface TabShortcutData {
  action: 'close-current' | 'switch-tab-nav' | 'switch-tab-index';
  shift?: boolean;
  index?: number;
}

interface ElectronAPI {
  changeOpacity: (val: number) => void;
  onStatusUpdate: (callback: (status: StatusData) => void) => void;
  getInitialStatus: () => Promise<InitialStatus>;
  toggleTempHide: () => void;
  updateTabs: (data: { urls: string[]; activeIndex: number }) => void;
  onMouseNav: (callback: (button: number) => void) => void;
  onOpenLinkInNewTab: (callback: (url: string) => void) => void;
  onTabShortcut: (callback: (data: TabShortcutData) => void) => void;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}

export {};
