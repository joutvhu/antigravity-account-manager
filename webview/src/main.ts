import type {
  DashboardStatePayload,
  ExtensionToWebviewMessage,
  ManagedAccountPublic,
} from '../../src/shared/types';
import {
  renderAccounts,
  renderBanners,
  renderShell,
  renderSummary,
  type SortMode,
} from './render';
import { getAvgQuotaPercent, getMinQuotaPercent } from './utils';
import { getVsCodeApi, postMessage } from './vscode';
import './styles.css';

const EMPTY_STATE: DashboardStatePayload = {
  accounts: [],
  activeEmail: null,
  ideSupported: true,
  isRefreshingAll: false,
  refreshingEmails: [],
  isCheckingAllHealth: false,
  checkingHealthEmails: [],
  switchingEmail: null,
  lastError: null,
  lastNotice: null,
};

function loadCachedUiState(): DashboardStatePayload {
  try {
    const cached = getVsCodeApi().getState<Partial<DashboardStatePayload>>();
    if (cached && Array.isArray(cached.accounts)) {
      return {
        ...EMPTY_STATE,
        ...cached,
        isRefreshingAll: false,
        refreshingEmails: [],
        isCheckingAllHealth: false,
        checkingHealthEmails: [],
        switchingEmail: null,
      };
    }
  } catch {
    // Ignore invalid cached webview state
  }
  return EMPTY_STATE;
}

class AccountManagerApp {
  private state: DashboardStatePayload = loadCachedUiState();
  private search = '';
  private sortMode: SortMode = 'quota';
  private editingEmail: string | null = null;
  private draftLabel = '';
  private nowMs = Date.now();

  private readonly root: HTMLElement;
  private readonly isPanel: boolean;

  private summarySlot!: HTMLElement;
  private bannersSlot!: HTMLElement;
  private accountsSlot!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private searchClearBtn!: HTMLButtonElement;
  private sortSelect!: HTMLSelectElement;
  private refreshAllBtn!: HTMLButtonElement;
  private checkAllHealthBtn!: HTMLButtonElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.isPanel = document.body.dataset.viewMode === 'panel';
    this.mount();
  }

  private mount(): void {
    this.root.innerHTML = renderShell(this.isPanel);

    this.summarySlot = this.root.querySelector<HTMLElement>('#summary-slot')!;
    this.bannersSlot = this.root.querySelector<HTMLElement>('#banners-slot')!;
    this.accountsSlot = this.root.querySelector<HTMLElement>('#accounts-slot')!;
    this.searchInput = this.root.querySelector<HTMLInputElement>('#search-input')!;
    this.searchClearBtn = this.root.querySelector<HTMLButtonElement>('#search-clear')!;
    this.sortSelect = this.root.querySelector<HTMLSelectElement>('#sort-select')!;
    this.refreshAllBtn = this.root.querySelector<HTMLButtonElement>('#btn-refresh-all')!;
    this.checkAllHealthBtn = this.root.querySelector<HTMLButtonElement>('#btn-check-all-health')!;

    this.bindEvents();
    this.render();

    window.addEventListener('message', (event: MessageEvent<ExtensionToWebviewMessage>) => {
      if (event.data?.type === 'state') {
        const next: DashboardStatePayload = {
          ...EMPTY_STATE,
          ...event.data.payload,
        };
        this.state = next;
        try {
          getVsCodeApi().setState(next);
        } catch {
          // Ignore webview setState error
        }
        if (this.editingEmail) {
          this.updateToolbarState();
        } else {
          this.render();
        }
      }
    });

    postMessage({ type: 'ready' });

    window.setInterval(() => {
      this.nowMs = Date.now();
      if (!this.editingEmail) {
        this.renderDynamicSections();
      }
    }, 30_000);
  }

  private bindEvents(): void {
    this.searchInput.addEventListener('input', () => {
      this.search = this.searchInput.value;
      this.searchClearBtn.hidden = this.search.length === 0;
      this.renderAccountsOnly();
    });

    this.searchClearBtn.addEventListener('click', () => {
      this.search = '';
      this.searchInput.value = '';
      this.searchClearBtn.hidden = true;
      this.searchInput.focus();
      this.renderAccountsOnly();
    });

    this.sortSelect.addEventListener('change', () => {
      this.sortMode = this.sortSelect.value as SortMode;
      this.renderAccountsOnly();
    });

    // Global delegated click handler for all action buttons
    this.root.addEventListener('click', (event) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]');
      if (!target || (target instanceof HTMLButtonElement && target.disabled)) {
        return;
      }

      const action = target.dataset.action;
      const email = target.dataset.email ?? '';
      const url = target.dataset.url ?? '';

      switch (action) {
        case 'addAccount':
          postMessage({ type: 'addAccount' });
          break;
        case 'captureCurrent':
          postMessage({ type: 'captureCurrent' });
          break;
        case 'refreshAll':
          postMessage({ type: 'refreshAll' });
          break;
        case 'checkAllHealth':
          postMessage({ type: 'checkAllHealth' });
          break;
        case 'openDashboard':
          postMessage({ type: 'openDashboard' });
          break;
        case 'reloadWindow':
          postMessage({ type: 'reloadWindow' });
          break;
        case 'dismissNotice':
          postMessage({ type: 'dismissNotice' });
          break;
        case 'refreshAccount':
          if (email) postMessage({ type: 'refreshAccount', email });
          break;
        case 'checkHealth':
          if (email) postMessage({ type: 'checkHealth', email });
          break;
        case 'removeAccount':
          if (email) postMessage({ type: 'removeAccount', email });
          break;
        case 'switchAccount':
          if (email) postMessage({ type: 'switchAccount', email, restartIde: false });
          break;
        case 'switchAccountRestart':
          if (email) postMessage({ type: 'switchAccount', email, restartIde: true });
          break;
        case 'openExternalUrl':
          if (url) postMessage({ type: 'openExternalUrl', url });
          break;
        case 'startRename': {
          const acc = this.state.accounts.find((a) => a.email === email);
          if (acc) {
            this.editingEmail = email;
            this.draftLabel = acc.label ?? '';
            this.renderAccountsOnly();
            this.focusLabelInput();
          }
          break;
        }
      }
    });

    // Delegated inline label editing events
    this.accountsSlot.addEventListener('input', (event) => {
      const input = event.target as HTMLElement | null;
      if (input instanceof HTMLInputElement && input.classList.contains('label-input')) {
        this.draftLabel = input.value;
      }
    });

    this.accountsSlot.addEventListener('submit', (event) => {
      const form = event.target as HTMLElement | null;
      if (form instanceof HTMLFormElement && form.classList.contains('label-form')) {
        event.preventDefault();
        this.commitRename();
      }
    });

    this.accountsSlot.addEventListener('keydown', (event) => {
      const input = event.target as HTMLElement | null;
      if (
        input instanceof HTMLInputElement &&
        input.classList.contains('label-input') &&
        event.key === 'Escape'
      ) {
        event.preventDefault();
        this.cancelRename();
      }
    });

    this.accountsSlot.addEventListener(
      'blur',
      (event) => {
        const input = event.target as HTMLElement | null;
        if (input instanceof HTMLInputElement && input.classList.contains('label-input')) {
          this.commitRename();
        }
      },
      true,
    );
  }

  private focusLabelInput(): void {
    const input = this.accountsSlot.querySelector<HTMLInputElement>('.label-input');
    if (input) {
      input.focus();
      input.select();
    }
  }

  private commitRename(): void {
    const email = this.editingEmail;
    if (!email) {
      return;
    }
    const label = this.draftLabel;
    this.editingEmail = null;
    this.draftLabel = '';
    postMessage({ type: 'renameLabel', email, label });
    this.renderAccountsOnly();
  }

  private cancelRename(): void {
    this.editingEmail = null;
    this.draftLabel = '';
    this.renderAccountsOnly();
  }

  private getBestCandidate(): ManagedAccountPublic | null {
    const others = this.state.accounts.filter(
      (a) =>
        a.email !== this.state.activeEmail &&
        !a.quota?.reauthRequired &&
        (!a.health || a.health.healthy),
    );
    if (others.length === 0) {
      return null;
    }
    return [...others].sort((a, b) => {
      const aScore = (getMinQuotaPercent(a) ?? -1) * 100 + (getAvgQuotaPercent(a) ?? -1);
      const bScore = (getMinQuotaPercent(b) ?? -1) * 100 + (getAvgQuotaPercent(b) ?? -1);
      return bScore - aScore;
    })[0];
  }

  private isActiveLow(): boolean {
    const activeAccount =
      this.state.accounts.find((a) => a.email === this.state.activeEmail) ?? null;
    if (!activeAccount) {
      return false;
    }
    const min = getMinQuotaPercent(activeAccount);
    return min !== null && min <= 20;
  }

  private getFilteredAccounts(): ManagedAccountPublic[] {
    const q = this.search.trim().toLowerCase();
    const list = q
      ? this.state.accounts.filter(
          (a) =>
            a.email.toLowerCase().includes(q) ||
            (a.label ?? '').toLowerCase().includes(q) ||
            (a.name ?? '').toLowerCase().includes(q),
        )
      : [...this.state.accounts];

    list.sort((a, b) => {
      if (this.sortMode === 'active') {
        if (a.email === this.state.activeEmail) return -1;
        if (b.email === this.state.activeEmail) return 1;
      }
      if (this.sortMode === 'recent') {
        return (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
      }
      const aLocked = a.health && !a.health.healthy ? 1 : 0;
      const bLocked = b.health && !b.health.healthy ? 1 : 0;
      if (aLocked !== bLocked) return aLocked - bLocked;
      const aMin = getMinQuotaPercent(a) ?? -1;
      const bMin = getMinQuotaPercent(b) ?? -1;
      if (bMin !== aMin) return bMin - aMin;
      return (getAvgQuotaPercent(b) ?? -1) - (getAvgQuotaPercent(a) ?? -1);
    });

    return list;
  }

  private updateToolbarState(): void {
    this.refreshAllBtn.disabled = this.state.isRefreshingAll;
    this.refreshAllBtn
      .querySelector('.svg-icon')
      ?.classList.toggle('spin', this.state.isRefreshingAll);

    this.checkAllHealthBtn.disabled =
      this.state.isCheckingAllHealth || this.state.accounts.length === 0;
    this.checkAllHealthBtn
      .querySelector('.svg-icon')
      ?.classList.toggle('pulse', this.state.isCheckingAllHealth);
  }

  private renderAccountsOnly(): void {
    const filtered = this.getFilteredAccounts();
    const hasSearch = this.search.trim().length > 0;
    this.accountsSlot.innerHTML = renderAccounts(
      filtered,
      this.state,
      this.editingEmail,
      this.draftLabel,
      this.nowMs,
      hasSearch,
    );
  }

  private renderDynamicSections(): void {
    const summaryHtml = renderSummary(this.state.accounts, this.state.activeEmail);
    this.summarySlot.innerHTML = summaryHtml;
    this.summarySlot.hidden = summaryHtml.length === 0;

    this.bannersSlot.innerHTML = renderBanners(
      this.state,
      this.isActiveLow(),
      this.getBestCandidate(),
    );

    this.renderAccountsOnly();
  }

  private render(): void {
    this.updateToolbarState();
    this.renderDynamicSections();
  }
}

const rootEl = document.getElementById('root');
if (rootEl) {
  new AccountManagerApp(rootEl);
}
