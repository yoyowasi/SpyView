export interface Tab {
  id: string;
  title: string;
  url: string;
  active: boolean;
  loading?: boolean;
  ready?: boolean;
  uaSynced?: boolean;
  needsUaReload?: boolean;
}

const DEFAULT_URL = 'https://www.google.com?hl=ko';
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1';

function toDesktopUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (
      /^m\.(naver\.com|daum\.net|nate\.com|youtube\.com|facebook\.com|dcinside\.com|inven\.co\.kr|ruliweb\.com|fmkorea\.com|clien\.net|ppomppu\.co\.kr)$/i.test(
        parsed.hostname
      )
    ) {
      parsed.hostname = parsed.hostname.replace(/^m\./i, 'www.');
      return parsed.toString();
    }
    if (/^m\.[a-z0-9-]+\.(naver\.com|daum\.net|nate\.com)$/i.test(parsed.hostname)) {
      parsed.hostname = parsed.hostname.replace(/^m\./i, '');
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return url;
}

export class BrowserToolbar extends HTMLElement {
  private backBtn!: HTMLButtonElement;
  private forwardBtn!: HTMLButtonElement;
  private reloadBtn!: HTMLButtonElement;
  private addressInput!: HTMLInputElement;
  private statusBadge!: HTMLSpanElement;
  private statusText!: HTMLSpanElement;
  private statusDot!: HTMLSpanElement;
  private opacitySlider!: HTMLInputElement;
  private opacityValue!: HTMLSpanElement;

  private tabsListContainer!: HTMLDivElement;
  private tabAddBtn!: HTMLButtonElement;
  private viewportContainer!: HTMLDivElement;
  private preloadPath: string | null = null;
  private desktopUA: string = navigator.userAgent;

  private tabs: Tab[] = [];
  private activeTabId: string | null = null;
  private isMobileUA = false;
  private isDraggingTab = false;
  private osdTimeoutId: any = null;

  constructor() {
    super();
  }

  connectedCallback() {
    this.render();
    this.initElements();
    this.setupListeners();
    this.initInitialStatus();
  }

  private render() {
    this.innerHTML = `
      <!-- 1. 최상단 멀티 탭바 영역 -->
      <div class="tab-bar-container">
        <div class="tabs-list" id="tabs-list"></div>
        <button class="tab-add-btn" id="btn-add-tab" title="새 탭 추가 (Ctrl+T)">+</button>
      </div>

      <!-- 2. 네비게이션 및 주소창 툴바 영역 -->
      <div class="toolbar">
        <div class="nav-group">
          <button class="nav-btn btn-back" title="뒤로 가기" disabled>
            <svg viewBox="0 0 24 24"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>
          </button>
          <button class="nav-btn btn-forward" title="앞으로 가기" disabled>
            <svg viewBox="0 0 24 24"><path d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8-8-8z"/></svg>
          </button>
          <button class="nav-btn btn-reload" title="새로고침 (Ctrl+R / F5)">
            <svg viewBox="0 0 24 24"><path d="M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>
          </button>
        </div>

        <div class="address-bar-wrapper">
          <input type="text" class="address-bar" value="" placeholder="주소 또는 검색어를 입력하세요" />
        </div>

        <!-- 실시간 투명도 슬라이더 -->
        <div class="slider-group">
          <span class="slider-label">투명도</span>
          <input type="range" class="slider-range-input" min="10" max="100" step="5" value="50" />
          <span class="slider-value">50%</span>
        </div>

        <!-- 600px 상태 표시 배지 -->
        <span class="status-badge inactive">
          <span class="status-dot"></span>
          <span class="status-text">비활성 (800px)</span>
        </span>
      </div>
    `;
  }

  private initElements() {
    this.backBtn = this.querySelector('.btn-back') as HTMLButtonElement;
    this.forwardBtn = this.querySelector('.btn-forward') as HTMLButtonElement;
    this.reloadBtn = this.querySelector('.btn-reload') as HTMLButtonElement;
    this.addressInput = this.querySelector('.address-bar') as HTMLInputElement;

    this.statusBadge = this.querySelector('.status-badge') as HTMLSpanElement;
    this.statusText = this.querySelector('.status-text') as HTMLSpanElement;
    this.statusDot = this.querySelector('.status-dot') as HTMLSpanElement;

    this.opacitySlider = this.querySelector('.slider-range-input') as HTMLInputElement;
    this.opacityValue = this.querySelector('.slider-value') as HTMLSpanElement;

    this.tabsListContainer = this.querySelector('#tabs-list') as HTMLDivElement;
    this.tabAddBtn = this.querySelector('#btn-add-tab') as HTMLButtonElement;
    this.viewportContainer = document.getElementById('viewport-container') as HTMLDivElement;
  }

  private setupListeners() {
    // 1. 주소창 포커스 시 전체 선택 & 엔터 입력 감지
    this.addressInput.addEventListener('focus', () => {
      this.addressInput.select();
    });

    this.addressInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.navigateActiveTab();
        this.addressInput.blur();
      } else if (e.key === 'Escape') {
        const activeTab = this.tabs.find(t => t.id === this.activeTabId);
        if (activeTab) {
          this.addressInput.value = activeTab.url;
        }
        this.addressInput.blur();
      }
    });

    // 2. 뒤로/앞으로/새로고침 버튼 연결
    this.backBtn.addEventListener('click', () => {
      const activeWebview = this.getActiveWebview();
      if (activeWebview && activeWebview.canGoBack()) {
        activeWebview.goBack();
      }
    });

    this.forwardBtn.addEventListener('click', () => {
      const activeWebview = this.getActiveWebview();
      if (activeWebview && activeWebview.canGoForward()) {
        activeWebview.goForward();
      }
    });

    this.reloadBtn.addEventListener('click', () => {
      const activeWebview = this.getActiveWebview();
      if (activeWebview) {
        activeWebview.reload();
      }
    });

    // 3. 새 탭 추가 버튼 클릭
    this.tabAddBtn.addEventListener('click', () => {
      this.createNewTab(DEFAULT_URL);
    });

    // 4. 투명도 슬라이더 이벤트
    this.opacitySlider.addEventListener('input', (e) => {
      const target = e.target as HTMLInputElement;
      const percentVal = parseInt(target.value, 10);
      this.opacityValue.textContent = `${percentVal}%`;

      const opacityVal = percentVal / 100;
      window.electronAPI.changeOpacity(opacityVal);
    });

    // 5. 메인 프로세스로부터의 실시간 상태 갱신 리스너 연결
    window.electronAPI.onStatusUpdate((status) => {
      this.updateStatusUI(status.currentWidth, status.isUnderThreshold, status.opacity);
      if (status.showOsd) {
        this.showOpacityOSD(status.opacity);
      }
      this.checkUserAgentTransition(status.isUnderThreshold);
    });

    // 창 뒤 화면 밝기에 따른 상단바 라이트/다크 전환 (판단은 메인 프로세스가 함)
    window.electronAPI.onThemeUpdate(({ dark }) => {
      document.documentElement.classList.toggle('theme-dark', dark);
    });

    // 6. 마우스 4/5번(뒤로/앞으로) 네비게이션 감지 (메인에서 중복 제거된 단일 이벤트 수신)
    window.electronAPI.onMouseNav((button) => {
      this.handleMouseNavigation(button);
    });

    // 7. 새 창 생성 차단 시 새 탭 생성 가로채기
    window.electronAPI.onOpenLinkInNewTab((url) => {
      this.createNewTab(url);
    });

    // 8. 단축키 가로채기 수신
    window.electronAPI.onTabShortcut((data) => {
      if (data.action === 'close-current') {
        this.closeActiveTabDirectly();
      } else if (data.action === 'new-tab') {
        this.createNewTab(DEFAULT_URL);
      } else if (data.action === 'reload-tab') {
        try {
          this.getActiveWebview()?.reload();
        } catch {
          // 웹뷰가 아직 준비 전(dom-ready 이전)이면 무시
        }
      } else if (data.action === 'focus-address') {
        this.addressInput.focus();
        this.addressInput.select();
      } else if (data.action === 'switch-tab-nav') {
        this.navigateTabSequence(data.shift ?? false);
      } else if (data.action === 'switch-tab-index') {
        this.switchTabByIndex(data.index ?? 0);
      } else if (data.action === 'zoom-in') {
        this.adjustActiveWebviewZoom(1);
      } else if (data.action === 'zoom-out') {
        this.adjustActiveWebviewZoom(-1);
      } else if (data.action === 'zoom-reset') {
        this.adjustActiveWebviewZoom(0);
      }
    });
  }

  private adjustActiveWebviewZoom(deltaOrReset: -1 | 0 | 1) {
    const activeWebview = this.getActiveWebview();
    if (!activeWebview) return;
    try {
      if (deltaOrReset === 0) {
        activeWebview.setZoomLevel(0);
      } else {
        const currentZoom = activeWebview.getZoomLevel();
        const nextZoom = Math.min(9, Math.max(-5, currentZoom + deltaOrReset));
        activeWebview.setZoomLevel(nextZoom);
      }
    } catch {
      // webview not ready yet
    }
  }

  private handleMouseNavigation(button: number) {
    const activeWebview = this.getActiveWebview();
    if (!activeWebview) return;

    try {
      if (button === 3 && activeWebview.canGoBack()) {
        activeWebview.goBack();
      } else if (button === 4 && activeWebview.canGoForward()) {
        activeWebview.goForward();
      }
    } catch {
      // ignore if webview not ready
    }
  }

  private getActiveWebview(): any {
    if (!this.activeTabId) return null;
    return document.getElementById(`webview-${this.activeTabId}`);
  }

  private updateNavButtons() {
    const activeWebview = this.getActiveWebview();
    if (!activeWebview) {
      this.backBtn.disabled = true;
      this.forwardBtn.disabled = true;
      return;
    }
    try {
      this.backBtn.disabled = !activeWebview.canGoBack();
      this.forwardBtn.disabled = !activeWebview.canGoForward();
    } catch {
      this.backBtn.disabled = true;
      this.forwardBtn.disabled = true;
    }
  }

  private navigateActiveTab() {
    const activeWebview = this.getActiveWebview();
    if (!activeWebview) return;

    const input = this.addressInput.value.trim();
    if (!input) return;

    const url = BrowserToolbar.resolveAddressInput(input);
    // 이동 실패(주소 없음·광고 차단 등)는 웹뷰가 오류 화면으로 보여 주므로 기록만 남긴다
    activeWebview.loadURL(url).catch((err: unknown) => console.warn('Navigation failed:', url, err));
  }

  /**
   * 주소창 입력을 이동할 URL로 바꾼다.
   * - http(s):// 로 시작하면 그대로
   * - localhost / 127.0.0.1 / IPv4 주소(192.168.0.1)는 http:// (공유기·로컬 서버는 대개 https가 없음)
   * - 공백 없는 도메인 형태(naver.com)는 https://
   * - 그 외(공백 포함 문장, "3.14" 같은 숫자)는 구글 검색
   */
  static resolveAddressInput(input: string): string {
    if (/^https?:\/\//i.test(input)) return input;
    if (/\s/.test(input)) return BrowserToolbar.searchUrl(input);
    if (/^(localhost|\[::1\])(:\d+)?([/?#]|$)/i.test(input)) return 'http://' + input;

    const host = input.split(/[/:?#]/)[0];
    if (/^[\d.]+$/.test(host)) {
      // 숫자와 점만 있으면 점 3개짜리 IPv4일 때만 주소, 아니면 숫자 검색으로 본다
      return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? 'http://' + input : BrowserToolbar.searchUrl(input);
    }
    // 최상위 도메인은 글자로 시작하는 2자 이상 (도메인.한국 같은 한글 도메인 포함), 끝의 점 하나는 허용
    if (/^[^.]+(\.[^.]+)*\.\p{L}[\p{L}\p{N}-]+\.?$/u.test(host)) return 'https://' + input;
    return BrowserToolbar.searchUrl(input);
  }

  private static searchUrl(query: string): string {
    return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
  }

  /**
   * 새 탭 생성 및 하단 웹뷰 동적 맵핑
   */
  private createNewTab(url: string, activate = true) {
    const tabId = 'tab-' + Math.random().toString(36).slice(2, 11);

    let defaultTitle = '새 탭';
    if (url.includes('google.com')) {
      defaultTitle = 'Google';
    }

    const newTab: Tab = {
      id: tabId,
      title: defaultTitle,
      url: url,
      active: activate,
      ready: false
    };

    if (activate) {
      this.tabs.forEach(t => (t.active = false));
      this.activeTabId = tabId;
    }
    this.tabs.push(newTab);

    // 1. 하단 웹뷰 영역 생성 및 마운트 (src 설정 전 preload 및 useragent 선적용)
    const webview = document.createElement('webview');
    webview.setAttribute('id', `webview-${tabId}`);
    webview.setAttribute('allowpopups', '');
    if (this.preloadPath) {
      webview.setAttribute('preload', this.preloadPath);
    }
    webview.setAttribute('useragent', this.isMobileUA ? MOBILE_UA : this.desktopUA);
    webview.setAttribute('src', url);

    webview.addEventListener('dom-ready', () => {
      const tab = this.tabs.find(t => t.id === tabId);
      if (tab) {
        tab.ready = true;
      }
      try {
        const expectedUA = this.isMobileUA ? MOBILE_UA : this.desktopUA;
        if (tab && !tab.uaSynced && webview.getUserAgent() !== expectedUA) {
          tab.uaSynced = true;
          webview.setUserAgent(expectedUA);
          webview.reload();
          return;
        }
        if (tab) {
          tab.uaSynced = true;
        }
      } catch {}
      this.triggerWebviewReflow(webview);
      this.updateNavButtons();
    });

    if (activate) {
      const allWebviews = this.viewportContainer.querySelectorAll('webview');
      allWebviews.forEach(wv => wv.classList.remove('active-webview'));
      webview.className = 'active-webview';
    } else {
      webview.className = '';
    }

    this.viewportContainer.appendChild(webview);

    // 웹뷰 관련 이벤트 연결
    this.bindWebviewEvents(webview, tabId);

    // 2. 탭바 UI 다시 렌더링
    this.renderTabsList();

    // 3. 주소창 주소 및 버튼 상태 갱신
    if (activate) {
      this.addressInput.value = url;
      this.updateNavButtons();
    }

    // 탭 상태 메인으로 동기화
    this.syncTabsToMain();
  }

  /**
   * 초기 기동 시 창을 수동 리사이즈하지 않아도 Chromium GuestView(ResizeObserver)와
   * 내부 window.onresize가 즉시 발화하도록 1px 네이티브 리플로우 및 합성 이벤트를 함께 트리거
   */
  private triggerWebviewReflow(webview: any) {
    try {
      webview.style.width = 'calc(100% - 1px)';
      requestAnimationFrame(() => {
        webview.style.width = '100%';
        try {
          webview.executeJavaScript('window.dispatchEvent(new Event("resize"));').catch(() => {});
        } catch {}
      });
    } catch {}
  }

  /**
   * 웹뷰 네비게이션 및 타이틀 업데이트 감지 바인딩
   */
  private bindWebviewEvents(webview: any, tabId: string) {
    // 1. 네비게이션 시 주소창 및 탭 URL 갱신
    const onNavigate = () => {
      try {
        const currentUrl = webview.getURL();
        const tab = this.tabs.find(t => t.id === tabId);
        if (tab && currentUrl) {
          tab.url = currentUrl;
          // 사용자가 주소창에 타이핑 중이 아닐 때만 주소창 값을 갱신
          if (this.activeTabId === tabId && document.activeElement !== this.addressInput) {
            this.addressInput.value = currentUrl;
          }
          if (this.activeTabId === tabId) {
            this.updateNavButtons();
          }
          this.syncTabsToMain();
        }
      } catch {
        // ignore
      }
    };

    // 2. 웹페이지 타이틀 변경 시 탭 이름 동기화
    const onTitleChange = (e: any) => {
      const tab = this.tabs.find(t => t.id === tabId);
      if (tab && e.title) {
        tab.title = e.title;
        this.renderTabsList();
      }
    };

    // 3. 로딩 스피너 제어용 이벤트
    webview.addEventListener('did-start-loading', () => {
      const tab = this.tabs.find(t => t.id === tabId);
      if (tab) {
        tab.loading = true;
        this.renderTabsList();
      }
    });

    webview.addEventListener('did-stop-loading', () => {
      const tab = this.tabs.find(t => t.id === tabId);
      if (tab) {
        tab.loading = false;
        this.renderTabsList();
      }
      if (this.activeTabId === tabId) {
        this.triggerWebviewReflow(webview);
        this.updateNavButtons();
      }
    });

    webview.addEventListener('did-navigate', onNavigate);
    webview.addEventListener('did-navigate-in-page', onNavigate);
    webview.addEventListener('page-title-updated', onTitleChange);
  }

  private renderTabsList() {
    // 탭 드래그 앤 드롭 진행 중에는 DOM 재생성을 보류하여 드래그가 끊기지 않게 보호
    if (this.isDraggingTab) return;

    this.tabsListContainer.innerHTML = '';

    this.tabs.forEach(tab => {
      const tabEl = document.createElement('div');
      tabEl.className = `tab-item ${tab.active ? 'active' : ''}`;
      tabEl.setAttribute('data-id', tab.id);
      tabEl.setAttribute('draggable', 'true');

      if (tab.loading) {
        const spinnerEl = document.createElement('span');
        spinnerEl.className = 'tab-spinner';
        tabEl.appendChild(spinnerEl);
      }

      const titleEl = document.createElement('span');
      titleEl.className = 'tab-title';
      titleEl.title = tab.title;
      titleEl.textContent = tab.title;
      tabEl.appendChild(titleEl);

      const closeBtn = document.createElement('span');
      closeBtn.className = 'tab-close-btn';
      closeBtn.setAttribute('data-close-id', tab.id);
      closeBtn.textContent = '×';
      tabEl.appendChild(closeBtn);

      // 드래그 앤 드롭 이벤트 바인딩
      tabEl.addEventListener('dragstart', (e) => {
        this.isDraggingTab = true;
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', tab.id);
        }
        tabEl.classList.add('dragging');
      });

      tabEl.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = 'move';
        }
        tabEl.classList.add('drag-over');
      });

      tabEl.addEventListener('dragleave', () => {
        tabEl.classList.remove('drag-over');
      });

      tabEl.addEventListener('dragend', () => {
        this.isDraggingTab = false;
        this.renderTabsList();
      });

      tabEl.addEventListener('drop', (e) => {
        e.preventDefault();
        this.isDraggingTab = false;
        tabEl.classList.remove('drag-over');
        if (!e.dataTransfer) return;
        const srcId = e.dataTransfer.getData('text/plain');
        if (srcId && srcId !== tab.id) {
          this.reorderTabs(srcId, tab.id);
        } else {
          this.renderTabsList();
        }
      });

      // 탭 전환 이벤트 바인딩
      tabEl.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        if (target.classList.contains('tab-close-btn')) {
          return;
        }
        this.switchTab(tab.id);
      });

      // 마우스 휠 클릭(가운데 버튼)으로 탭 닫기 지원
      tabEl.addEventListener('auxclick', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
          this.closeTab(tab.id);
        }
      });

      // 탭 닫기 이벤트 바인딩
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeTab(tab.id);
      });

      this.tabsListContainer.appendChild(tabEl);
    });
  }

  private reorderTabs(srcId: string, targetId: string) {
    const srcIndex = this.tabs.findIndex(t => t.id === srcId);
    const targetIndex = this.tabs.findIndex(t => t.id === targetId);
    if (srcIndex === -1 || targetIndex === -1) return;

    const [movedTab] = this.tabs.splice(srcIndex, 1);
    this.tabs.splice(targetIndex, 0, movedTab);

    this.renderTabsList();
    this.syncTabsToMain();
  }

  private switchTab(tabId: string) {
    this.activeTabId = tabId;
    this.tabs.forEach(t => (t.active = t.id === tabId));

    // 1. 웹뷰 가시성 교체 (active-webview 클래스로 제어)
    const allWebviews = this.viewportContainer.querySelectorAll('webview');
    let activeWv: any = null;
    allWebviews.forEach(wv => {
      if (wv.getAttribute('id') === `webview-${tabId}`) {
        wv.classList.add('active-webview');
        activeWv = wv;
      } else {
        wv.classList.remove('active-webview');
      }
    });

    // 2. 주소창 주소 및 네비게이션 버튼 복원 (비활성 상태에서 보류된 UA 리로드가 있으면 전환 시점에 실행)
    const activeTab = this.tabs.find(t => t.id === tabId);
    if (activeTab) {
      this.addressInput.value = activeTab.url;
      if (activeTab.needsUaReload && activeTab.ready && activeWv) {
        activeTab.needsUaReload = false;
        this.reloadWebviewWithTargetUA(activeWv, activeTab, this.isMobileUA);
      }
    }
    this.updateNavButtons();

    // 3. UI 갱신
    this.renderTabsList();

    // 4. 활성화된 웹뷰에 포커스 부여
    if (activeWv) {
      setTimeout(() => {
        try {
          activeWv.focus();
        } catch {}
      }, 50);
    }

    this.syncTabsToMain();
  }

  private closeTab(tabId: string) {
    const tabIndex = this.tabs.findIndex(t => t.id === tabId);
    if (tabIndex === -1) return;

    const wasActive = this.tabs[tabIndex].active;

    // 1. DOM에서 웹뷰 엘리먼트 제거
    const webview = document.getElementById(`webview-${tabId}`);
    if (webview) {
      this.viewportContainer.removeChild(webview);
    }

    // 2. 탭 배열에서 삭제
    this.tabs.splice(tabIndex, 1);

    // 3. 탭 전환 처리
    if (this.tabs.length === 0) {
      this.createNewTab(DEFAULT_URL);
    } else if (wasActive) {
      const nextActiveIndex = Math.min(tabIndex, this.tabs.length - 1);
      const nextActiveTab = this.tabs[nextActiveIndex];
      this.switchTab(nextActiveTab.id);
    } else {
      this.renderTabsList();
      this.syncTabsToMain();
    }
  }

  private async initInitialStatus() {
    try {
      const status = await window.electronAPI.getInitialStatus();
      const underThreshold = Boolean(status.isUnderThreshold);
      this.isMobileUA = underThreshold;
      this.preloadPath = status.preloadPath ?? null;
      if (status.defaultUserAgent) {
        this.desktopUA = status.defaultUserAgent;
      }

      this.updateStatusUI(status.currentWidth ?? 800, underThreshold, status.opacity);

      // 탭 복원 처리: 초기 활성 탭은 처음부터 active 상태로 마운트하여 초기 뷰포트 크기와 모바일 렌더링을 보장
      const urls: string[] = status.urls && status.urls.length > 0 ? status.urls : [DEFAULT_URL];
      const activeIdx: number = status.activeTabIndex ?? 0;
      const targetIndex = Math.max(0, Math.min(activeIdx, urls.length - 1));

      urls.forEach((url, idx) => {
        this.createNewTab(url, idx === targetIndex);
      });

      // 최초 구동 시 포커스가 붕 뜨지 않도록 강제 지연 포커싱 적용
      setTimeout(() => {
        const activeWv = this.getActiveWebview();
        if (activeWv) {
          try {
            activeWv.focus();
          } catch {}
        }
      }, 300);
    } catch (err) {
      console.error('Failed to get initial status:', err);
      this.createNewTab(DEFAULT_URL);
    }
  }

  private syncTabsToMain() {
    const urls = this.tabs.map(t => t.url);
    const activeIndex = this.tabs.findIndex(t => t.id === this.activeTabId);
    window.electronAPI.updateTabs({ urls, activeIndex: Math.max(0, activeIndex) });
  }

  private updateStatusUI(currentWidth: number, isUnderThreshold: boolean, opacity: number) {
    if (isUnderThreshold) {
      this.statusBadge.className = 'status-badge active';
      this.statusText.textContent = `투명화 활성 (${currentWidth}px)`;
    } else {
      this.statusBadge.className = 'status-badge inactive';
      this.statusText.textContent = `비활성 (${currentWidth}px)`;
    }

    const percentVal = Math.round(opacity * 100);
    if (this.opacitySlider.value !== percentVal.toString()) {
      this.opacitySlider.value = percentVal.toString();
      this.opacityValue.textContent = `${percentVal}%`;
    }
  }

  private closeActiveTabDirectly() {
    if (this.activeTabId) {
      this.closeTab(this.activeTabId);
    }
  }

  private navigateTabSequence(shiftKey: boolean) {
    if (this.tabs.length <= 1) return;
    const currentIndex = this.tabs.findIndex(t => t.id === this.activeTabId);
    if (currentIndex === -1) return;

    let nextIndex = shiftKey ? currentIndex - 1 : currentIndex + 1;
    if (nextIndex < 0) {
      nextIndex = this.tabs.length - 1;
    } else if (nextIndex >= this.tabs.length) {
      nextIndex = 0;
    }

    const nextTab = this.tabs[nextIndex];
    if (nextTab) {
      this.switchTab(nextTab.id);
    }
  }

  private switchTabByIndex(index: number) {
    if (index < 0 || index >= this.tabs.length) return;
    const targetTab = this.tabs[index];
    if (targetTab) {
      this.switchTab(targetTab.id);
    }
  }

  private reloadWebviewWithTargetUA(wv: any, tab: Tab, isUnderThreshold: boolean) {
    const targetUA = isUnderThreshold ? MOBILE_UA : this.desktopUA;
    tab.uaSynced = true;
    wv.setUserAgent(targetUA);
    const currentUrl = wv.getURL() || tab.url;
    if (!isUnderThreshold && currentUrl) {
      const desktopUrl = toDesktopUrl(currentUrl);
      if (desktopUrl !== currentUrl) {
        wv.loadURL(desktopUrl).catch((err: unknown) => console.warn('Navigation failed:', desktopUrl, err));
        return;
      }
    }
    wv.reload();
  }

  private checkUserAgentTransition(isUnderThreshold: boolean) {
    if (this.isMobileUA === isUnderThreshold) return;
    this.isMobileUA = isUnderThreshold;

    const targetUA = isUnderThreshold ? MOBILE_UA : this.desktopUA;

    // 활성 탭은 즉시 리로드하고 비활성 백그라운드 탭은 탭 전환 시 지연 리로드하여 동시 부하 방지
    const allWebviews = this.viewportContainer.querySelectorAll('webview');
    allWebviews.forEach((wv: any) => {
      try {
        wv.setAttribute('useragent', targetUA);
        const idAttr = wv.getAttribute('id') || '';
        const tabId = idAttr.replace('webview-', '');
        const tab = this.tabs.find(t => t.id === tabId);

        if (tab && tab.ready) {
          if (tab.id === this.activeTabId) {
            tab.needsUaReload = false;
            this.reloadWebviewWithTargetUA(wv, tab, isUnderThreshold);
          } else {
            tab.needsUaReload = true;
          }
        }
      } catch (err) {
        console.error('Failed to change user agent:', err);
      }
    });
  }

  private showOpacityOSD(opacity: number) {
    const osd = document.getElementById('opacity-osd');
    if (!osd) return;

    if (this.osdTimeoutId) {
      clearTimeout(this.osdTimeoutId);
    }

    const percent = Math.round(opacity * 100);
    osd.textContent = `투명도: ${percent}%`;
    osd.classList.add('visible');

    this.osdTimeoutId = setTimeout(() => {
      osd.classList.remove('visible');
      this.osdTimeoutId = null;
    }, 1200);
  }
}

customElements.define('browser-toolbar', BrowserToolbar);
