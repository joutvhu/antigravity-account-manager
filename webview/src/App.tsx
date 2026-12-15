import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ExternalLink,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  ShieldCheck,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  DashboardStatePayload,
  ExtensionToWebviewMessage,
  ManagedAccountPublic,
} from '../../src/shared/types';
import { AccountCard } from './components/AccountCard';
import { getAvgQuotaPercent, getMinQuotaPercent } from './utils';
import { getVsCodeApi, postMessage } from './vscode';

type SortMode = 'quota' | 'active' | 'recent';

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

export const App: React.FC = () => {
  const [state, setState] = useState<DashboardStatePayload>(loadCachedUiState);
  const [search, setSearch] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('quota');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isPanel = document.body.dataset.viewMode === 'panel';

  useEffect(() => {
    const onMessage = (event: MessageEvent<ExtensionToWebviewMessage>) => {
      if (event.data?.type === 'state') {
        const next = {
          ...EMPTY_STATE,
          ...event.data.payload,
        };
        setState(next);
        try {
          getVsCodeApi().setState(next);
        } catch {
          // Ignore webview setState error
        }
      }
    };
    window.addEventListener('message', onMessage);
    postMessage({ type: 'ready' });

    const ticker = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => {
      window.removeEventListener('message', onMessage);
      clearInterval(ticker);
    };
  }, []);

  const bestCandidate = useMemo<ManagedAccountPublic | null>(() => {
    const others = state.accounts.filter(
      (a) =>
        a.email !== state.activeEmail &&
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
  }, [state.accounts, state.activeEmail]);

  const activeAccount = useMemo(
    () => state.accounts.find((a) => a.email === state.activeEmail) ?? null,
    [state.accounts, state.activeEmail],
  );

  const activeLow = useMemo(() => {
    if (!activeAccount) {
      return false;
    }
    const min = getMinQuotaPercent(activeAccount);
    return min !== null && min <= 20;
  }, [activeAccount]);

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? state.accounts.filter(
          (a) =>
            a.email.toLowerCase().includes(q) ||
            (a.label ?? '').toLowerCase().includes(q) ||
            (a.name ?? '').toLowerCase().includes(q),
        )
      : [...state.accounts];

    list.sort((a, b) => {
      if (sortMode === 'active') {
        if (a.email === state.activeEmail) return -1;
        if (b.email === state.activeEmail) return 1;
      }
      if (sortMode === 'recent') {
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
  }, [state.accounts, state.activeEmail, search, sortMode]);

  return (
    <div className={`app-shell ${isPanel ? 'mode-panel' : 'mode-sidebar'}`}>
      <header className="top-bar">
        <div className="top-actions">
          <button
            className="btn-primary"
            onClick={() => postMessage({ type: 'addAccount' })}
            title="Sign in with a Google account in browser"
          >
            <Plus size={14} /> Add Account
          </button>

          <button
            className="btn-secondary"
            onClick={() => postMessage({ type: 'captureCurrent' })}
            title="Save currently active Antigravity IDE account"
          >
            <UserCheck size={14} /> Capture
          </button>

          <button
            className="icon-btn"
            onClick={() => postMessage({ type: 'refreshAll' })}
            disabled={state.isRefreshingAll}
            title="Refresh all quotas"
          >
            <RefreshCw size={14} className={state.isRefreshingAll ? 'spin' : ''} />
          </button>

          <button
            className="icon-btn"
            onClick={() => postMessage({ type: 'checkAllHealth' })}
            disabled={state.isCheckingAllHealth || state.accounts.length === 0}
            title="Probe all accounts for service locks (TOS / Appeal) or verification blocks"
          >
            <ShieldCheck size={14} className={state.isCheckingAllHealth ? 'pulse' : ''} />
          </button>

          {!isPanel && (
            <button
              className="icon-btn"
              onClick={() => postMessage({ type: 'openDashboard' })}
              title="Open in full editor tab"
            >
              <ExternalLink size={14} />
            </button>
          )}
        </div>

        <div className="filter-bar">
          <div className="search-box">
            <Search size={13} />
            <input
              type="text"
              placeholder="Filter accounts..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <select
            className="sort-select"
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as SortMode)}
            title="Sort accounts"
          >
            <option value="quota">Highest Quota</option>
            <option value="active">Active First</option>
            <option value="recent">Recently Used</option>
          </select>
        </div>
      </header>

      {!state.ideSupported && (
        <div className="banner banner-warn">
          <AlertCircle size={14} />
          <span>
            <code>antigravityUnifiedStateSync</code> API not detected. Run inside Antigravity IDE to enable switching.
          </span>
        </div>
      )}

      {state.lastError && (
        <div className="banner banner-error">
          <AlertCircle size={14} />
          <span>{state.lastError}</span>
          <button className="icon-btn subtle" onClick={() => postMessage({ type: 'dismissNotice' })}>
            <X size={13} />
          </button>
        </div>
      )}

      {state.lastNotice && (
        <div className="banner banner-info">
          <span>{state.lastNotice.text}</span>
          <div className="banner-actions">
            {state.lastNotice.showReloadAction && (
              <button
                className="btn-secondary compact"
                onClick={() => postMessage({ type: 'reloadWindow' })}
              >
                <RotateCw size={12} /> Reload Window
              </button>
            )}
            <button
              className="icon-btn subtle"
              onClick={() => postMessage({ type: 'dismissNotice' })}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {activeLow && bestCandidate && (getMinQuotaPercent(bestCandidate) ?? 0) > 20 && (
        <div className="banner banner-recommend">
          <div className="recommend-text">
            <Sparkles size={14} />
            <span>
              Active quota is low. Best alternative:{' '}
              <strong>{bestCandidate.label || bestCandidate.email}</strong> (
              {getMinQuotaPercent(bestCandidate)}% min)
            </span>
          </div>
          <button
            className="btn-primary compact"
            disabled={state.switchingEmail !== null}
            onClick={() => postMessage({ type: 'switchAccount', email: bestCandidate.email })}
          >
            Switch Now
          </button>
        </div>
      )}

      <main className="accounts-container">
        {filteredAccounts.length === 0 ? (
          <div className="empty-state">
            <p className="empty-title">No accounts saved yet</p>
            <p className="empty-desc">
              Click <strong>Capture</strong> to save your currently signed-in account, or{' '}
              <strong>Add Account</strong> to connect another Google account.
            </p>
          </div>
        ) : (
          filteredAccounts.map((acc) => (
            <AccountCard
              key={acc.email}
              account={acc}
              isActive={acc.email === state.activeEmail}
              isRefreshing={state.refreshingEmails.includes(acc.email)}
              isCheckingHealth={state.checkingHealthEmails.includes(acc.email)}
              isSwitching={state.switchingEmail === acc.email}
              anySwitching={state.switchingEmail !== null}
              nowMs={nowMs}
              onSwitch={(email, restartIde) =>
                postMessage({ type: 'switchAccount', email, restartIde })
              }
              onRefresh={(email) => postMessage({ type: 'refreshAccount', email })}
              onCheckHealth={(email) => postMessage({ type: 'checkHealth', email })}
              onOpenExternalUrl={(url) => postMessage({ type: 'openExternalUrl', url })}
              onRemove={(email) => postMessage({ type: 'removeAccount', email })}
              onRenameLabel={(email, label) =>
                postMessage({ type: 'renameLabel', email, label })
              }
              onReauth={() => postMessage({ type: 'addAccount' })}
            />
          ))
        )}
      </main>
    </div>
  );
};
