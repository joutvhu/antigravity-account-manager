import type {
  AccountHealthInfo,
  DashboardStatePayload,
  ManagedAccountPublic,
} from '../../src/shared/types';
import { icon } from './icons';
import {
  escapeHtml,
  formatRelativeTime,
  formatResetCountdown,
  getAvatarHue,
  getInitials,
  getMinQuotaPercent,
  getQuotaTone,
} from './utils';

export type SortMode = 'quota' | 'active' | 'recent';

export function renderShell(isPanel: boolean): string {
  return `
    <div class="app-shell ${isPanel ? 'mode-panel' : 'mode-sidebar'}">
      <header class="top-bar">
        <div class="top-actions">
          <div class="top-actions-primary">
            <button
              type="button"
              class="btn-primary"
              data-action="addAccount"
              title="Sign in with a Google account in browser"
            >
              ${icon('plus', 14)}
              <span>Add Account</span>
            </button>

            <button
              type="button"
              class="btn-secondary"
              data-action="captureCurrent"
              title="Save currently active Antigravity IDE account"
            >
              ${icon('userCheck', 14)}
              <span>Capture</span>
            </button>
          </div>

          <div class="top-actions-tools">
            <button
              type="button"
              id="btn-refresh-all"
              class="icon-btn"
              data-action="refreshAll"
              title="Refresh all quotas"
            >
              ${icon('refreshCw', 14)}
            </button>

            <button
              type="button"
              id="btn-check-all-health"
              class="icon-btn"
              data-action="checkAllHealth"
              title="Probe all accounts for service locks (TOS / Appeal) or verification blocks"
            >
              ${icon('shieldCheck', 14)}
            </button>

            ${
              !isPanel
                ? `<button
                    type="button"
                    class="icon-btn"
                    data-action="openDashboard"
                    title="Open in full editor tab"
                  >
                    ${icon('externalLink', 14)}
                  </button>`
                : ''
            }

            <button
              type="button"
              class="icon-btn"
              data-action="openMoreMenu"
              title="More actions (Chrome import, workspace binding, backup, cache)"
            >
              ${icon('moreHorizontal', 14)}
            </button>
          </div>
        </div>

        <div class="filter-bar">
          <div class="search-box">
            ${icon('search', 13, 'search-icon')}
            <input
              id="search-input"
              type="text"
              placeholder="Filter accounts..."
              autocomplete="off"
              spellcheck="false"
            />
            <button
              type="button"
              id="search-clear"
              class="search-clear"
              title="Clear filter"
              hidden
            >
              ${icon('x', 12)}
            </button>
          </div>

          <select id="group-select" class="sort-select" title="Filter by group" hidden>
            <option value="">All Groups</option>
          </select>

          <select id="sort-select" class="sort-select" title="Sort accounts">
            <option value="quota">Highest Quota</option>
            <option value="active">Active First</option>
            <option value="recent">Recently Used</option>
          </select>
        </div>

        <div id="summary-slot" class="summary-strip" hidden></div>
      </header>

      <div id="banners-slot" class="banners-stack"></div>
      <main id="accounts-slot" class="accounts-container"></main>
    </div>
  `;
}

export function renderSummary(
  accounts: ManagedAccountPublic[],
  activeEmail: string | null,
): string {
  if (accounts.length === 0) {
    return '';
  }

  let lockedCount = 0;
  let healthyCount = 0;
  for (const acc of accounts) {
    if (acc.health) {
      if (acc.health.healthy) {
        healthyCount++;
      } else {
        lockedCount++;
      }
    }
  }

  const parts: string[] = [
    `<span class="summary-item"><strong>${accounts.length}</strong> ${accounts.length === 1 ? 'account' : 'accounts'}</span>`,
  ];

  if (healthyCount > 0) {
    parts.push(
      `<span class="summary-item is-healthy"><span class="summary-dot"></span>${healthyCount} healthy</span>`,
    );
  }
  if (lockedCount > 0) {
    parts.push(
      `<span class="summary-item is-locked"><span class="summary-dot"></span>${lockedCount} locked</span>`,
    );
  }

  const activeAcc = accounts.find((a) => a.email === activeEmail);
  const activeTag = activeAcc
    ? `<span class="summary-active" title="Active: ${escapeHtml(activeAcc.email)}">Active: <strong>${escapeHtml(activeAcc.label || activeAcc.name || activeAcc.email)}</strong></span>`
    : '';

  return `<div class="summary-left">${parts.join('<span class="summary-sep">·</span>')}</div>${activeTag}`;
}

export function renderBanners(
  state: DashboardStatePayload,
  activeLow: boolean,
  bestCandidate: ManagedAccountPublic | null,
): string {
  const parts: string[] = [];

  if (!state.ideSupported) {
    parts.push(`
      <div class="banner banner-warn">
        <div class="banner-body">
          ${icon('alertCircle', 14, 'banner-icon')}
          <span><code>antigravityUnifiedStateSync</code> API not detected. Run inside Antigravity IDE to enable switching.</span>
        </div>
      </div>
    `);
  }

  if (state.lastError) {
    parts.push(`
      <div class="banner banner-error">
        <div class="banner-body">
          ${icon('alertCircle', 14, 'banner-icon')}
          <span>${escapeHtml(state.lastError)}</span>
        </div>
        <button type="button" class="icon-btn subtle" data-action="dismissNotice" title="Dismiss">
          ${icon('x', 13)}
        </button>
      </div>
    `);
  }

  if (state.lastNotice) {
    parts.push(`
      <div class="banner banner-info">
        <div class="banner-body">
          <span>${escapeHtml(state.lastNotice.text)}</span>
        </div>
        <div class="banner-actions">
          ${
            state.lastNotice.showReloadAction
              ? `<button type="button" class="btn-secondary compact" data-action="reloadWindow">
                  ${icon('rotateCw', 12)} Reload
                </button>`
              : ''
          }
          <button type="button" class="icon-btn subtle" data-action="dismissNotice" title="Dismiss">
            ${icon('x', 13)}
          </button>
        </div>
      </div>
    `);
  }

  if (state.idleDrainWarning) {
    parts.push(`
      <div class="banner banner-warn">
        <div class="banner-body">
          ${icon('alertTriangle', 14, 'banner-icon')}
          <span>${escapeHtml(state.idleDrainWarning)}</span>
        </div>
        <button type="button" class="icon-btn subtle" data-action="dismissIdleDrain" title="Dismiss">
          ${icon('x', 13)}
        </button>
      </div>
    `);
  }

  if (state.workspaceBinding?.mismatch && state.workspaceBinding.boundEmail) {
    const bound = escapeHtml(state.workspaceBinding.boundEmail);
    const wsName = escapeHtml(state.workspaceBinding.workspaceName);
    parts.push(`
      <div class="banner banner-warn">
        <div class="banner-body">
          ${icon('pin', 14, 'banner-icon')}
          <span>Workspace <strong>${wsName}</strong> is bound to <strong>${bound}</strong>.</span>
        </div>
        <button
          type="button"
          class="btn-primary compact"
          data-action="switchAccount"
          data-email="${bound}"
          ${state.switchingEmail !== null ? 'disabled' : ''}
        >
          Switch
        </button>
      </div>
    `);
  }

  if (state.pendingAutoSwitch) {
    const offer = state.pendingAutoSwitch;
    const targetName = escapeHtml(offer.toLabel || offer.toEmail);
    parts.push(`
      <div class="banner banner-recommend">
        <div class="banner-body">
          ${icon('sparkles', 14, 'banner-icon')}
          <span>${escapeHtml(offer.reason)} Switch to <strong>${targetName}</strong> (${offer.minPercent}%)?</span>
        </div>
        <div class="banner-actions">
          <button
            type="button"
            class="btn-primary compact"
            data-action="acceptAutoSwitch"
            data-email="${escapeHtml(offer.toEmail)}"
            ${state.switchingEmail !== null ? 'disabled' : ''}
          >
            Switch
          </button>
          <button type="button" class="btn-secondary compact" data-action="snoozeAutoSwitch">
            10m
          </button>
        </div>
      </div>
    `);
  } else if (activeLow && bestCandidate && (getMinQuotaPercent(bestCandidate) ?? 0) > 20) {
    const label = escapeHtml(bestCandidate.label || bestCandidate.email);
    const minPct = getMinQuotaPercent(bestCandidate);
    parts.push(`
      <div class="banner banner-recommend">
        <div class="banner-body">
          ${icon('sparkles', 14, 'banner-icon')}
          <span>Low quota. Best switch: <strong>${label}</strong> (${minPct}% min)</span>
        </div>
        <button
          type="button"
          class="btn-primary compact"
          data-action="switchAccount"
          data-email="${escapeHtml(bestCandidate.email)}"
          ${state.switchingEmail !== null ? 'disabled' : ''}
        >
          Switch
        </button>
      </div>
    `);
  }

  if (state.rollbackAvailable) {
    parts.push(`
      <div class="banner banner-info">
        <div class="banner-body">
          ${icon('undo', 13, 'banner-icon')}
          <span>Rollback ready: <strong>${escapeHtml(state.rollbackAvailable.email)}</strong></span>
        </div>
        <button
          type="button"
          class="btn-secondary compact"
          data-action="restoreRollback"
          ${state.switchingEmail !== null ? 'disabled' : ''}
        >
          Restore
        </button>
      </div>
    `);
  }

  return parts.join('');
}

function getHealthBadgeLabel(health: AccountHealthInfo): string {
  switch (health.status) {
    case 'tos_violation':
      return 'Locked';
    case 'validation_required':
      return 'Verify';
    case 'region_restricted':
      return 'Region';
    default:
      return 'Error';
  }
}

function renderHealthPill(health: AccountHealthInfo, nowMs: number): string {
  if (health.healthy) {
    return `<span class="pill pill-healthy" title="Inference check passed (${escapeHtml(formatRelativeTime(health.checkedAt, nowMs))})">${icon('shieldCheck', 11)} Healthy</span>`;
  }
  const cls = health.status === 'validation_required' ? 'pill-verify' : 'pill-locked';
  return `<span class="pill ${cls}" title="${escapeHtml(health.message)}">${icon('shieldAlert', 11)} ${getHealthBadgeLabel(health)}</span>`;
}

function renderAccountCard(
  account: ManagedAccountPublic,
  state: DashboardStatePayload,
  editingEmail: string | null,
  draftLabel: string,
  editingGroupEmail: string | null,
  draftGroup: string,
  nowMs: number,
): string {
  const emailAttr = escapeHtml(account.email);
  const isActive = account.email === state.activeEmail;
  const isRefreshing = state.refreshingEmails.includes(account.email);
  const isCheckingHealth = state.checkingHealthEmails.includes(account.email);
  const isSwitching = state.switchingEmail === account.email;
  const anySwitching = state.switchingEmail !== null;
  const isEditing = editingEmail === account.email;

  const buckets = account.quota?.buckets ?? [];
  const minPct = getMinQuotaPercent(account);
  const health = account.health;
  const isLocked = health !== undefined && !health.healthy;

  const displayName = account.label || account.name || account.email;
  const hue = getAvatarHue(account.email);

  const avatarHtml = account.picture
    ? `<img class="avatar" src="${escapeHtml(account.picture)}" alt="" loading="lazy" />`
    : `<div class="avatar avatar-fallback" style="--avatar-hue: ${hue}">${escapeHtml(getInitials(account))}</div>`;

  const titleHtml = isEditing
    ? `<form class="label-form" data-email="${emailAttr}">
        <input
          class="label-input"
          type="text"
          value="${escapeHtml(draftLabel)}"
          placeholder="Nickname (e.g. Work)"
          data-email="${emailAttr}"
        />
      </form>`
    : `<span class="display-title" title="${emailAttr}">${escapeHtml(displayName)}</span>
       <button
         type="button"
         class="icon-btn subtle edit-btn ${account.pinned ? 'is-pinned' : ''}"
         data-action="togglePin"
         data-email="${emailAttr}"
         title="${account.pinned ? 'Unpin account' : 'Pin account'}"
       >${icon('pin', 11)}</button>
       <button
         type="button"
         class="icon-btn subtle edit-btn"
         data-action="startRename"
         data-email="${emailAttr}"
         title="Edit nickname"
       >${icon('pencil', 11)}</button>
       <button
         type="button"
         class="icon-btn subtle edit-btn"
         data-action="startGroup"
         data-email="${emailAttr}"
         title="Set group"
       >${icon('tag', 11)}</button>`;

  // Top-right primary status pill
  let headerStatusHtml = '';
  if (isActive) {
    headerStatusHtml = `<span class="pill pill-active"><span class="live-dot"></span>Active</span>`;
  } else if (health) {
    headerStatusHtml = renderHealthPill(health, nowMs);
  }

  // Secondary metadata row (group, tier, credits, plus health pill when active)
  const metaPills: string[] = [];
  if (editingGroupEmail === account.email) {
    metaPills.push(
      `<form class="group-form" data-email="${emailAttr}">
        <input
          class="group-input"
          type="text"
          value="${escapeHtml(draftGroup)}"
          placeholder="Group (e.g. Work)"
          data-email="${emailAttr}"
        />
      </form>`,
    );
  } else if (account.group) {
    metaPills.push(
      `<button type="button" class="pill pill-group" data-action="startGroup" data-email="${emailAttr}" title="Edit group">${icon('tag', 10)} ${escapeHtml(account.group)}</button>`,
    );
  }
  if (account.quota?.tierName) {
    metaPills.push(`<span class="pill pill-tier">${escapeHtml(account.quota.tierName)}</span>`);
  }
  if (account.quota?.availableCredits !== undefined) {
    metaPills.push(
      `<span class="pill pill-credits" title="Available AI Credits">${icon('coins', 11)} ${account.quota.availableCredits}</span>`,
    );
  }
  if (isActive && health) {
    metaPills.push(renderHealthPill(health, nowMs));
  }

  const metaRowHtml =
    metaPills.length > 0 ? `<div class="meta-pills">${metaPills.join('')}</div>` : '';

  const healthAlertHtml =
    health && !health.healthy
      ? `<div class="health-alert ${health.status === 'validation_required' ? 'is-verify' : ''}">
          <div class="health-alert-body">
            ${icon('shieldAlert', 13, 'health-alert-icon')}
            <span class="health-alert-msg">${escapeHtml(health.message)}</span>
          </div>
          ${
            health.actionUrl
              ? `<button
                  type="button"
                  class="btn-secondary compact health-action-btn"
                  data-action="openExternalUrl"
                  data-url="${escapeHtml(health.actionUrl)}"
                  title="${escapeHtml(health.actionUrl)}"
                >
                  ${icon('externalLink', 11)} ${escapeHtml(health.actionLabel || 'Open Appeal')}
                </button>`
              : ''
          }
        </div>`
      : '';

  const quotaErrorHtml = account.quota?.error
    ? `<div class="card-error">
        ${icon('alertTriangle', 13, 'card-error-icon')}
        <span class="card-error-text">${escapeHtml(account.quota.error)}</span>
        ${
          account.quota.reauthRequired
            ? `<button type="button" class="mini-link-btn" data-action="addAccount">Re-sign in</button>`
            : ''
        }
      </div>`
    : '';

  const quotaSectionHtml =
    buckets.length > 0
      ? `<div class="quota-list ${isLocked ? 'is-muted' : ''}">
          ${buckets
            .map((bucket) => {
              const tone = getQuotaTone(bucket.remainingPercent);
              const resetLabel = formatResetCountdown(bucket.resetTime, nowMs);
              const burnLabel = account.quota?.burnRates?.[bucket.key]?.label;
              const pct = Math.max(0, Math.min(100, bucket.remainingPercent));
              return `
                <div class="quota-row">
                  <div class="quota-row-top">
                    <span class="model-name">${escapeHtml(bucket.label)}</span>
                    <span class="quota-values">
                      ${
                        resetLabel && pct < 100
                          ? `<span class="reset-time" title="Resets at ${escapeHtml(bucket.resetTime ?? '')}">${escapeHtml(resetLabel)}</span>`
                          : ''
                      }
                      <span class="pct-label tone-${tone}">${pct}%</span>
                    </span>
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill tone-${tone}" style="width: ${pct}%"></div>
                  </div>
                  ${
                    burnLabel && pct > 0
                      ? `<div class="burn-rate-line" title="Estimated burn rate">${escapeHtml(burnLabel)}</div>`
                      : ''
                  }
                </div>
              `;
            })
            .join('')}
        </div>`
      : `<div class="empty-quota">
          ${
            account.quota?.error
              ? 'Quota unavailable'
              : account.quota?.fetchedAt
                ? 'No active quota buckets'
                : 'No quota data yet'
          }
        </div>`;

  const updatedText = account.quota?.fetchedAt
    ? formatRelativeTime(account.quota.fetchedAt, nowMs)
    : isRefreshing
      ? 'Syncing...'
      : 'Never';
  const footerMeta =
    minPct !== null && buckets.length > 1
      ? `Min ${minPct}% · ${updatedText}`
      : updatedText;

  return `
    <article class="account-card ${isActive ? 'is-active' : ''} ${isLocked ? 'is-locked' : ''}" data-email="${emailAttr}">
      <div class="card-header">
        <div class="identity-row">
          <div class="avatar-wrap">
            ${avatarHtml}
            ${isActive ? '<span class="avatar-active-dot" aria-hidden="true"></span>' : ''}
          </div>
          <div class="identity-meta">
            <div class="title-line">${titleHtml}</div>
            <div class="email-line" title="${emailAttr}">${emailAttr}</div>
          </div>
          ${headerStatusHtml ? `<div class="header-status">${headerStatusHtml}</div>` : ''}
        </div>
        ${metaRowHtml}
      </div>

      ${healthAlertHtml}
      ${quotaErrorHtml}
      ${quotaSectionHtml}

      <div class="card-footer">
        <span class="updated-at" title="${escapeHtml(footerMeta)}">${escapeHtml(footerMeta)}</span>

        <div class="card-actions">
          <div class="action-group">
            <button
              type="button"
              class="icon-btn ghost"
              data-action="checkHealth"
              data-email="${emailAttr}"
              title="Check lock / service status"
              ${isCheckingHealth ? 'disabled' : ''}
            >
              ${icon('shieldCheck', 13, isCheckingHealth ? 'pulse' : '')}
            </button>

            <button
              type="button"
              class="icon-btn ghost"
              data-action="refreshAccount"
              data-email="${emailAttr}"
              title="Refresh quota"
              ${isRefreshing ? 'disabled' : ''}
            >
              ${icon('refreshCw', 13, isRefreshing ? 'spin' : '')}
            </button>

            <button
              type="button"
              class="icon-btn ghost danger"
              data-action="removeAccount"
              data-email="${emailAttr}"
              title="Remove account"
              ${anySwitching ? 'disabled' : ''}
            >
              ${icon('trash2', 13)}
            </button>

            ${
              !isActive
                ? `<button
                    type="button"
                    class="icon-btn ghost"
                    data-action="switchAccountRestart"
                    data-email="${emailAttr}"
                    title="Switch & Full Restart IDE"
                    ${anySwitching ? 'disabled' : ''}
                  >
                    ${icon('power', 13)}
                  </button>`
                : ''
            }
          </div>

          ${
            !isActive
              ? `<button
                  type="button"
                  class="btn-primary switch-btn"
                  data-action="switchAccount"
                  data-email="${emailAttr}"
                  title="${
                    state.switchMode === 'inPlace'
                      ? 'Switch account in-place (no window reload)'
                      : state.switchMode === 'restartIde'
                        ? 'Switch account & restart Antigravity IDE'
                        : 'Switch account & reload window (~1.5s)'
                  }"
                  ${anySwitching ? 'disabled' : ''}
                >
                  ${icon('arrowRightLeft', 12)}
                  <span>${isSwitching ? 'Switching...' : 'Switch'}</span>
                </button>`
              : ''
          }
        </div>
      </div>
    </article>
  `;
}

export function renderAccounts(
  accounts: ManagedAccountPublic[],
  state: DashboardStatePayload,
  editingEmail: string | null,
  draftLabel: string,
  editingGroupEmail: string | null,
  draftGroup: string,
  nowMs: number,
  hasSearchFilter: boolean,
): string {
  if (accounts.length === 0) {
    if (hasSearchFilter) {
      return `
        <div class="empty-state">
          <div class="empty-icon">${icon('search', 20)}</div>
          <p class="empty-title">No matching accounts</p>
          <p class="empty-desc">Try a different name or email filter.</p>
        </div>
      `;
    }

    return `
      <div class="empty-state">
        <div class="empty-icon">${icon('users', 22)}</div>
        <p class="empty-title">No accounts saved yet</p>
        <p class="empty-desc">
          Click <strong>Capture</strong> to save your currently signed-in account, or
          <strong>Add Account</strong> to connect another Google account.
        </p>
      </div>
    `;
  }

  return accounts
    .map((acc) =>
      renderAccountCard(
        acc,
        state,
        editingEmail,
        draftLabel,
        editingGroupEmail,
        draftGroup,
        nowMs,
      ),
    )
    .join('');
}
