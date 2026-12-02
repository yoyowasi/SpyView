export interface Tab {
  id: string;
  title: string;
  url: string;
  active: boolean;
  loading?: boolean;
}

const DEFAULT_URL = 'https://www.google.com?hl=ko';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1';
// 웹뷰 기본 UA는 앱 셸과 같은 세션 UA이므로 셸의 UA를 데스크톱 UA로 쓴다
const DESKTOP_UA = navigator.userAgent;
// 마우스 뒤로/앞으로 버튼 한 번에 preload mouseup과 Windows app-command가 함께 와서
// 두 칸씩 이동하는 것을 막기 위한 간격
const MOUSE_NAV_DEDUPE_MS = 300;

let tabSeq = 0;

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

  private tabs: Tab[] = [];
  private activeTabId: string | null = null;
  private isMobileUA = false;
  private osdTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private lastOpacity: number | null = null;
  private lastMouseNav = { button: -1, time: 0 };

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
        <button class="tab-add-btn" id="btn-add-tab" title="새 탭 추가">+</button>
      </div>

      <!-- 2. 네비게이션 및 주소창 툴바 영역 -->
      <div class="toolbar">
        <div class="nav-group">
          <button class="nav-btn btn-back" title="뒤로 가기">
            <svg viewBox="0 0 24 24"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>
          </button>
          <button class="nav-btn btn-forward" title="앞으로 가기">
            <svg viewBox="0 0 24 24"><path d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8-8-8z"/></svg>
          </button>
          <button class="nav-btn btn-reload" title="새로고침">
            <svg viewBox="0 0 24 24"><path d="M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>
          </button>
        </div>

        <div class="address-bar-wrapper">
          <input type="text" class="address-bar" value="" placeholder="주소를 입력하세요" />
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
    // 1. 주소창 입력 엔터 감지
    this.addressInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.navigateActiveTab();
      }
    });

    // 2. 뒤로/앞으로/새로고침 버튼 연결
    this.backBtn.addEventListener('click', () => this.goBack());
    this.forwardBtn.addEventListener('click', () => this.goForward());
    this.reloadBtn.addEventListener('click', () => {
      this.withActiveWebview(wv => wv.reload());
    });

    // 3. 새 탭 추가 버튼 클릭
    this.tabAddBtn.addEventListener('click', () => {
      this.createNewTab(DEFAULT_URL);
    });

    // 4. 투명도 슬라이더 이벤트
    this.opacitySlider.addEventListener('input', (e) => {
      const target = e.target as HTMLInputElement;
      const percentVal = parseInt(target.value);
      this.opacityValue.textContent = `${percentVal}%`;
      
      const opacityVal = percentVal / 100;
      window.electronAPI.changeOpacity(opacityVal);
    });

    // 5. 메인 프로세스로부터의 실시간 상태 갱신 리스너 연결
    window.electronAPI.onStatusUpdate((status) => {
      this.updateStatusUI(status.currentWidth, status.isUnderThreshold, status.opacity);
      // 창 크기만 바뀐 경우에는 OSD를 띄우지 않고, 투명도 값이 바뀐 경우에만 띄운다
      if (this.lastOpacity !== null && this.lastOpacity !== status.opacity) {
        this.showOpacityOSD(status.opacity);
      }
      this.lastOpacity = status.opacity;
      this.checkUserAgentTransition(status.isUnderThreshold);
    });

    // 6. 마우스 4/5번(뒤로/앞으로) 네비게이션 감지
    //    셸·웹뷰의 mouseup은 preload가, Windows app-command는 메인이 전달한다
    window.electronAPI.onMouseNav((button) => {
      this.handleMouseNavigation(button);
    });

    // 8. 새 창 생성 차단 시 새 탭 생성 가로채기
    window.electronAPI.onOpenLinkInNewTab((url) => {
      this.createNewTab(url);
    });

    // 9. 웹뷰 내부 단축키 가로채기 수신
    window.electronAPI.onTabShortcut((data) => {
      if (data.action === 'close-current') {
        this.closeActiveTabDirectly();
      } else if (data.action === 'switch-tab-nav') {
        this.navigateTabSequence(data.shift ?? false);
      } else if (data.action === 'switch-tab-index') {
        this.switchTabByIndex(data.index ?? 0);
      }
    });
  }

  private handleMouseNavigation(button: number) {
    const now = Date.now();
    if (button === this.lastMouseNav.button && now - this.lastMouseNav.time < MOUSE_NAV_DEDUPE_MS) {
      return;
    }
    this.lastMouseNav = { button, time: now };

    if (button === 3) {
      this.goBack();
    } else if (button === 4) {
      this.goForward();
    }
  }

  private goBack() {
    this.withActiveWebview(wv => {
      if (wv.canGoBack()) wv.goBack();
    });
  }

  private goForward() {
    this.withActiveWebview(wv => {
      if (wv.canGoForward()) wv.goForward();
    });
  }

  // 웹뷰 메서드는 dom-ready 전에 부르면 예외가 나므로 한곳에서 감싼다
  private withActiveWebview(action: (wv: any) => void) {
    const activeWebview = this.getActiveWebview();
    if (!activeWebview) return;
    try {
      action(activeWebview);
    } catch (err) {
      console.warn('Webview is not ready yet:', err);
    }
  }

  private getActiveWebview(): any {
    if (!this.activeTabId) return null;
    return document.getElementById(`webview-${this.activeTabId}`);
  }

  private navigateActiveTab() {
    const input = this.addressInput.value.trim();
    if (!input) return;
    const url = BrowserToolbar.resolveAddressInput(input);
    this.withActiveWebview(wv => wv.loadURL(url));
  }

  /**
   * 주소창 입력을 이동할 URL로 바꾼다.
   * - http(s):// 로 시작하면 그대로
   * - localhost / 127.0.0.1 은 http://
   * - 공백 없는 도메인 형태(naver.com, 192.168.0.1)는 https://
   * - 그 외(공백 포함 문장, "1.5" 같은 숫자)는 구글 검색
   */
  static resolveAddressInput(input: string): string {
    if (/^https?:\/\//i.test(input)) return input;
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(input)) return 'http://' + input;
    if (!/\s/.test(input) && /^[^\s/]+\.[^\s/.]{2,}/.test(input)) return 'https://' + input;
    return `https://www.google.com/search?q=${encodeURIComponent(input)}`;
  }

  /**
   * 새 탭 생성 및 하단 웹뷰 동적 맵핑
   */
  private createNewTab(url: string, activate = true) {
    const tabId = `tab-${Date.now().toString(36)}-${tabSeq++}`;

    // URL에 google.com이 포함되어 있으면 기본 타이틀을 'Google'로 미리 설정
    const defaultTitle = url.includes('google.com') ? 'Google' : '새 탭';

    const newTab: Tab = {
      id: tabId,
      title: defaultTitle,
      url: url,
      active: activate
    };

    if (activate) {
      // 기존 활성화 탭 비활성화
      this.tabs.forEach(t => t.active = false);
      this.activeTabId = tabId;
    }
    this.tabs.push(newTab);

    // 1. 하단 웹뷰 영역 생성 및 마운트
    const webview = document.createElement('webview');
    webview.setAttribute('id', `webview-${tabId}`);
    webview.setAttribute('src', url);
    webview.setAttribute('allowpopups', '');
    // preload는 메인 프로세스의 will-attach-webview에서 강제로 지정한다.
    // 첫 로딩부터 현재 창 너비에 맞는 UA로 열리도록 속성으로 지정
    if (this.isMobileUA) {
      webview.setAttribute('useragent', MOBILE_UA);
    }

    // UA 전환 시점에 아직 준비 전이던 웹뷰는 준비되는 즉시 맞는 UA로 다시 연다
    webview.addEventListener('dom-ready', () => {
      try {
        const isMobileNow = webview.getUserAgent() === MOBILE_UA;
        if (isMobileNow !== this.isMobileUA) {
          webview.setUserAgent(this.isMobileUA ? MOBILE_UA : DESKTOP_UA);
          webview.reload();
        }
      } catch (err) {
        console.warn('Failed to sync user agent:', err);
      }
    });

    if (activate) {
      // 먼저 기존 웹뷰들의 active-webview 클래스를 제거한 뒤 새 웹뷰에 부여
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

    // 3. 주소창 주소 갱신
    if (activate) {
      this.addressInput.value = url;
    }

    // 탭 상태 메인으로 동기화
    this.syncTabsToMain();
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
        if (tab) {
          tab.url = currentUrl;
          if (this.activeTabId === tabId) {
            this.addressInput.value = currentUrl;
          }
          this.syncTabsToMain();
        }
      } catch (err) {
        // ignore
      }
    };

    // 2. 웹페이지 타이틀 변경 시 탭 이름 동기화
    const onTitleChange = (e: any) => {
      const tab = this.tabs.find(t => t.id === tabId);
      if (tab) {
        tab.title = e.title || tab.url;
        this.renderTabsList();
      }
    };

    // 3. 새 창 열기(target="_blank")는 메인 프로세스의 setWindowOpenHandler가 가로채
    //    open-link-in-new-tab 으로 전달한다 (webview의 new-window 이벤트는 Electron에서 제거됨)

    // 4. 로딩 스피너 제어용 이벤트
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
    });

    webview.addEventListener('did-navigate', onNavigate);
    webview.addEventListener('did-navigate-in-page', onNavigate);
    webview.addEventListener('page-title-updated', onTitleChange);
  }

  private renderTabsList() {
    this.tabsListContainer.innerHTML = '';
    
    this.tabs.forEach(tab => {
      const tabEl = document.createElement('div');
      tabEl.className = `tab-item ${tab.active ? 'active' : ''}`;
      tabEl.setAttribute('data-id', tab.id);
      tabEl.setAttribute('draggable', 'true');

      // 탭 제목은 웹페이지가 정하는 값이므로 innerHTML이 아닌 textContent로 넣는다
      // (제목에 HTML을 넣어 셸 화면에 스크립트를 주입하는 것을 막음)
      if (tab.loading) {
        const spinner = document.createElement('span');
        spinner.className = 'tab-spinner';
        tabEl.appendChild(spinner);
      }
      const titleEl = document.createElement('span');
      titleEl.className = 'tab-title';
      titleEl.title = tab.title;
      titleEl.textContent = tab.title;
      const closeBtn = document.createElement('span');
      closeBtn.className = 'tab-close-btn';
      closeBtn.textContent = '×';
      tabEl.append(titleEl, closeBtn);

      // 드래그 앤 드롭 이벤트 바인딩
      tabEl.addEventListener('dragstart', (e) => {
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
        tabEl.classList.remove('dragging');
        const items = this.tabsListContainer.querySelectorAll('.tab-item');
        items.forEach(item => item.classList.remove('drag-over'));
      });

      tabEl.addEventListener('drop', (e) => {
        e.preventDefault();
        tabEl.classList.remove('drag-over');
        if (!e.dataTransfer) return;
        const srcId = e.dataTransfer.getData('text/plain');
        if (srcId && srcId !== tab.id) {
          this.reorderTabs(srcId, tab.id);
        }
      });

      // 탭 전환 이벤트 바인딩
      tabEl.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        if (target.classList.contains('tab-close-btn')) {
          // 탭 닫기 클릭 시 전환 이벤트 스킵
          return;
        }
        this.switchTab(tab.id);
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

    // tabs 배열 내 위치 변경
    const [movedTab] = this.tabs.splice(srcIndex, 1);
    this.tabs.splice(targetIndex, 0, movedTab);

    // UI 리렌더링 및 메인 프로세스 상태 갱신
    this.renderTabsList();
    this.syncTabsToMain();
  }

  private switchTab(tabId: string) {
    this.activeTabId = tabId;
    this.tabs.forEach(t => t.active = (t.id === tabId));

    // 1. 웹뷰 가시성 교체 (active-webview 클래스로 제어)
    const allWebviews = this.viewportContainer.querySelectorAll('webview');
    let activeWv: any = null;
    allWebviews.forEach(wv => {
      if (wv.id === `webview-${tabId}`) {
        wv.classList.add('active-webview');
        activeWv = wv;
      } else {
        wv.classList.remove('active-webview');
      }
    });

    // 2. 주소창 주소 복원
    const activeTab = this.tabs.find(t => t.id === tabId);
    if (activeTab) {
      this.addressInput.value = activeTab.url;
    }

    // 3. UI 갱신
    this.renderTabsList();

    // 4. 활성화된 웹뷰에 포커스 부여
    if (activeWv) {
      setTimeout(() => {
        try {
          activeWv.focus();
        } catch (e) {}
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
      // 모든 탭이 닫히면 새 구글 탭 자동 생성
      this.createNewTab(DEFAULT_URL);
    } else if (wasActive) {
      // 활성 탭이 닫혔다면, 인접한 탭으로 자동 포커스 이동
      const nextActiveIndex = Math.min(tabIndex, this.tabs.length - 1);
      const nextActiveTab = this.tabs[nextActiveIndex];
      this.switchTab(nextActiveTab.id);
    } else {
      // 비활성 탭이 닫힌 경우는 탭 리스트 UI만 리렌더링
      this.renderTabsList();
      this.syncTabsToMain();
    }
  }

  private async initInitialStatus() {
    try {
      const status = await window.electronAPI.getInitialStatus();
      this.updateStatusUI(status.currentWidth ?? 800, status.isUnderThreshold ?? false, status.opacity);
      this.lastOpacity = status.opacity;
      // 좁은 창으로 시작하면 첫 로딩부터 모바일 UA로 연다 (이전에는 첫 크기 변경 때까지 데스크톱 UA였음)
      this.isMobileUA = status.isUnderThreshold ?? false;

      // 탭 복원 처리: 모든 탭을 비활성 상태로 먼저 생성한 뒤 마지막에 한 번만 활성화
      const urls: string[] = status.urls?.length ? status.urls : [DEFAULT_URL];
      const activeIdx: number = status.activeTabIndex ?? 0;

      urls.forEach((url) => {
        this.createNewTab(url, false);
      });

      // 최종 활성화 포커스 복원 (한 번만 전환)
      const targetIndex = Math.min(Math.max(0, activeIdx), this.tabs.length - 1);
      const targetActiveTab = this.tabs[targetIndex];
      if (targetActiveTab) {
        this.switchTab(targetActiveTab.id);
      }

      // 최초 구동 시 포커스가 붕 뜨지 않도록 강제 지연 포커싱 적용
      setTimeout(() => {
        const activeWv = this.getActiveWebview();
        if (activeWv) {
          try {
            activeWv.focus();
          } catch (e) {}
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

  private checkUserAgentTransition(isUnderThreshold: boolean) {
    if (this.isMobileUA === isUnderThreshold) return;
    this.isMobileUA = isUnderThreshold;

    const targetUA = isUnderThreshold ? MOBILE_UA : DESKTOP_UA;

    // 모든 웹뷰의 User-Agent를 교체하고 리로드 (리로드해야 새 UA 화면이 로드됨)
    // 아직 준비 전인 웹뷰는 여기서 예외가 나며, dom-ready 핸들러가 맞는 UA로 다시 연다
    const allWebviews = this.viewportContainer.querySelectorAll('webview');
    allWebviews.forEach((wv: any) => {
      try {
        wv.setUserAgent(targetUA);
        wv.reload();
      } catch {
        // dom-ready 전: dom-ready 핸들러에서 처리
      }
    });
  }

  private showOpacityOSD(opacity: number) {
    const osd = document.getElementById('opacity-osd');
    if (!osd) return;

    // 타이머가 작동 중이면 초기화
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
