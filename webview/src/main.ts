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
import { compareAccountsByQuota, getMinQuotaPercent } from './utils';
import { getVsCodeApi, postMessage } from './vscode';
import './styles.css';

const EMPTY_STATE: DashboardStatePayload = {
  accounts: [],
  activeEmail: null,
  ideSupported: true,
  switchMode: 'reloadWindow',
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
  private groupFilter = '';
  private sortMode: SortMode = 'quota';
  private editingEmail: string | null = null;
  private draftLabel = '';
  private editingGroupEmail: string | null = null;
  private draftGroup = '';
  private nowMs = Date.now();

  private readonly root: HTMLElement;
  private readonly isPanel: boolean;

  private summarySlot!: HTMLElement;
  private bannersSlot!: HTMLElement;
  private accountsSlot!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private searchClearBtn!: HTMLButtonElement;
  private groupSelect!: HTMLSelectElement;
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
    this.groupSelect = this.root.querySelector<HTMLSelectElement>('#group-select')!;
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
        if (this.editingEmail || this.editingGroupEmail) {
          this.updateToolbarState();
        } else {
          this.render();
        }
      }
    });

    postMessage({ type: 'ready' });

    window.setInterval(() => {
      this.nowMs = Date.now();
      if (!this.editingEmail && !this.editingGroupEmail) {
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

    this.groupSelect.addEventListener('change', () => {
      this.groupFilter = this.groupSelect.value;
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
        case 'importChromeProfiles':
          postMessage({ type: 'importChromeProfiles' });
          break;
        case 'bindWorkspace':
          postMessage({ type: 'bindWorkspace' });
          break;
        case 'exportAccounts':
          postMessage({ type: 'exportAccounts' });
          break;
        case 'importAccounts':
          postMessage({ type: 'importAccounts' });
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
        case 'openMoreMenu':
          postMessage({ type: 'openMoreMenu' });
          break;
        case 'reloadWindow':
          postMessage({ type: 'reloadWindow' });
          break;
        case 'restoreRollback':
          postMessage({ type: 'restoreRollback' });
          break;
        case 'dismissNotice':
          postMessage({ type: 'dismissNotice' });
          break;
        case 'dismissIdleDrain':
          postMessage({ type: 'dismissIdleDrain' });
          break;
        case 'acceptAutoSwitch':
          if (email) postMessage({ type: 'acceptAutoSwitch', email });
          break;
        case 'snoozeAutoSwitch':
          postMessage({ type: 'snoozeAutoSwitch' });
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
        case 'togglePin':
          if (email) postMessage({ type: 'togglePin', email });
          break;
        case 'openExternalUrl':
          if (url) postMessage({ type: 'openExternalUrl', url });
          break;
        case 'startRename': {
          const acc = this.state.accounts.find((a) => a.email === email);
          if (acc) {
            this.editingGroupEmail = null;
            this.editingEmail = email;
            this.draftLabel = acc.label ?? '';
            this.renderAccountsOnly();
            this.focusInput('.label-input');
          }
          break;
        }
        case 'startGroup': {
          const acc = this.state.accounts.find((a) => a.email === email);
          if (acc) {
            this.editingEmail = null;
            this.editingGroupEmail = email;
            this.draftGroup = acc.group ?? '';
            this.renderAccountsOnly();
            this.focusInput('.group-input');
          }
          break;
        }
      }
    });

    // Delegated inline label & group editing events
    this.accountsSlot.addEventListener('input', (event) => {
      const input = event.target as HTMLElement | null;
      if (input instanceof HTMLInputElement && input.classList.contains('label-input')) {
        this.draftLabel = input.value;
      } else if (input instanceof HTMLInputElement && input.classList.contains('group-input')) {
        this.draftGroup = input.value;
      }
    });

    this.accountsSlot.addEventListener('submit', (event) => {
      const form = event.target as HTMLElement | null;
      if (form instanceof HTMLFormElement && form.classList.contains('label-form')) {
        event.preventDefault();
        this.commitRename();
      } else if (form instanceof HTMLFormElement && form.classList.contains('group-form')) {
        event.preventDefault();
        this.commitGroup();
      }
    });

    this.accountsSlot.addEventListener('keydown', (event) => {
      const input = event.target as HTMLElement | null;
      if (input instanceof HTMLInputElement && event.key === 'Escape') {
        if (input.classList.contains('label-input')) {
          event.preventDefault();
          this.cancelRename();
        } else if (input.classList.contains('group-input')) {
          event.preventDefault();
          this.cancelGroup();
        }
      }
    });

    this.accountsSlot.addEventListener(
      'blur',
      (event) => {
        const input = event.target as HTMLElement | null;
        if (input instanceof HTMLInputElement && input.classList.contains('label-input')) {
          this.commitRename();
        } else if (input instanceof HTMLInputElement && input.classList.contains('group-input')) {
          this.commitGroup();
        }
      },
      true,
    );
  }

  private focusInput(selector: string): void {
    const input = this.accountsSlot.querySelector<HTMLInputElement>(selector);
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

  private commitGroup(): void {
    const email = this.editingGroupEmail;
    if (!email) {
      return;
    }
    const group = this.draftGroup;
    this.editingGroupEmail = null;
    this.draftGroup = '';
    postMessage({ type: 'setAccountGroup', email, group });
    this.renderAccountsOnly();
  }

  private cancelGroup(): void {
    this.editingGroupEmail = null;
    this.draftGroup = '';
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
    return [...others].sort(compareAccountsByQuota)[0];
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
    const g = this.groupFilter.trim().toLowerCase();
    const list = this.state.accounts.filter((a) => {
      if (g && (a.group ?? '').trim().toLowerCase() !== g) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        a.email.toLowerCase().includes(q) ||
        (a.label ?? '').toLowerCase().includes(q) ||
        (a.group ?? '').toLowerCase().includes(q) ||
        (a.name ?? '').toLowerCase().includes(q)
      );
    });

    list.sort((a, b) => {
      if (this.sortMode === 'active') {
        if (a.email === this.state.activeEmail) return -1;
        if (b.email === this.state.activeEmail) return 1;
      }
      const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      if (pinDiff !== 0) return pinDiff;
      if (this.sortMode === 'recent') {
        return (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
      }
      const aLocked = a.health && !a.health.healthy ? 1 : 0;
      const bLocked = b.health && !b.health.healthy ? 1 : 0;
      if (aLocked !== bLocked) return aLocked - bLocked;
      return compareAccountsByQuota(a, b);
    });

    return list;
  }

  private updateGroupSelect(): void {
    const groups = Array.from(
      new Set(
        this.state.accounts
          .map((a) => (a.group ?? '').trim())
          .filter((g) => g.length > 0),
      ),
    ).sort((a, b) => a.localeCompare(b));

    if (groups.length === 0) {
      this.groupFilter = '';
      this.groupSelect.hidden = true;
      return;
    }

    this.groupSelect.hidden = false;
    const prev = this.groupFilter;
    this.groupSelect.innerHTML = [
      '<option value="">All Groups</option>',
      ...groups.map((g) => {
        const escaped = g.replace(/"/g, '&quot;').replace(/</g, '&lt;');
        return `<option value="${escaped}">${escaped}</option>`;
      }),
    ].join('');
    this.groupFilter = groups.includes(prev) ? prev : '';
    this.groupSelect.value = this.groupFilter;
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
    const hasSearch = this.search.trim().length > 0 || this.groupFilter.length > 0;
    this.accountsSlot.innerHTML = renderAccounts(
      filtered,
      this.state,
      this.editingEmail,
      this.draftLabel,
      this.editingGroupEmail,
      this.draftGroup,
      this.nowMs,
      hasSearch,
    );
  }

  private renderDynamicSections(): void {
    this.updateGroupSelect();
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
