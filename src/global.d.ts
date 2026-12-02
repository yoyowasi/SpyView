interface StatusData {
  currentWidth: number;
  isUnderThreshold: boolean;
  opacity: number;
  showOsd?: boolean;
}

interface InitialStatus extends StatusData {
  urls: string[];
  activeTabIndex: number;
  preloadPath: string;
  defaultUserAgent: string;
}

interface TabShortcutData {
  action:
    | 'close-current'
    | 'switch-tab-nav'
    | 'switch-tab-index'
    | 'new-tab'
    | 'reload-tab'
    | 'focus-address'
    | 'zoom-in'
    | 'zoom-out'
    | 'zoom-reset';
  shift?: boolean;
  index?: number;
}

interface ElectronAPI {
  changeOpacity: (val: number) => void;
  onStatusUpdate: (callback: (status: StatusData) => void) => void;
  getInitialStatus: () => Promise<InitialStatus>;
  onThemeUpdate: (callback: (theme: { dark: boolean }) => void) => void;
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
