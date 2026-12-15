import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Coins,
  ExternalLink,
  Pencil,
  Power,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { ManagedAccountPublic } from '../../../src/shared/types';
import {
  formatRelativeTime,
  formatResetCountdown,
  getInitials,
  getMinQuotaPercent,
  getQuotaTone,
} from '../utils';

interface AccountCardProps {
  account: ManagedAccountPublic;
  isActive: boolean;
  isRefreshing: boolean;
  isCheckingHealth: boolean;
  isSwitching: boolean;
  anySwitching: boolean;
  nowMs: number;
  onSwitch: (email: string, restartIde?: boolean) => void;
  onRefresh: (email: string) => void;
  onCheckHealth: (email: string) => void;
  onOpenExternalUrl: (url: string) => void;
  onRemove: (email: string) => void;
  onRenameLabel: (email: string, label: string) => void;
  onReauth: () => void;
}

export const AccountCard: React.FC<AccountCardProps> = ({
  account,
  isActive,
  isRefreshing,
  isCheckingHealth,
  isSwitching,
  anySwitching,
  nowMs,
  onSwitch,
  onRefresh,
  onCheckHealth,
  onOpenExternalUrl,
  onRemove,
  onRenameLabel,
  onReauth,
}) => {
  const [editingLabel, setEditingLabel] = useState(false);
  const [draftLabel, setDraftLabel] = useState(account.label ?? '');

  const buckets = account.quota?.buckets ?? [];
  const minPct = getMinQuotaPercent(account);
  const health = account.health;
  const isLocked = health !== undefined && !health.healthy;

  const handleSaveLabel = () => {
    onRenameLabel(account.email, draftLabel);
    setEditingLabel(false);
  };

  return (
    <article className={`account-card ${isActive ? 'is-active' : ''} ${isLocked ? 'is-locked' : ''}`}>
      <div className="card-header">
        <div className="identity-row">
          {account.picture ? (
            <img className="avatar" src={account.picture} alt="" />
          ) : (
            <div className="avatar avatar-fallback">{getInitials(account)}</div>
          )}

          <div className="identity-meta">
            <div className="title-line">
              {editingLabel ? (
                <form
                  className="label-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSaveLabel();
                  }}
                >
                  <input
                    className="label-input"
                    value={draftLabel}
                    placeholder="Nickname (e.g. Work)"
                    autoFocus
                    onChange={(e) => setDraftLabel(e.target.value)}
                    onBlur={handleSaveLabel}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setDraftLabel(account.label ?? '');
                        setEditingLabel(false);
                      }
                    }}
                  />
                </form>
              ) : (
                <>
                  <span className="display-title" title={account.email}>
                    {account.label || account.name || account.email}
                  </span>
                  <button
                    className="icon-btn subtle"
                    title="Edit nickname"
                    onClick={() => {
                      setDraftLabel(account.label ?? '');
                      setEditingLabel(true);
                    }}
                  >
                    <Pencil size={12} />
                  </button>
                </>
              )}
            </div>

            <div className="email-line" title={account.email}>
              {account.email}
            </div>
          </div>
        </div>

        <div className="badges">
          {isActive && (
            <span className="badge badge-active">
              <Check size={11} /> Active
            </span>
          )}
          {account.quota?.tierName && (
            <span className="badge badge-tier">{account.quota.tierName}</span>
          )}
          {account.quota?.availableCredits !== undefined && (
            <span className="badge badge-credits" title="Available AI Credits">
              <Coins size={11} /> {account.quota.availableCredits}
            </span>
          )}
          {health && health.healthy && (
            <span
              className="badge badge-healthy"
              title={`Inference check passed (${formatRelativeTime(health.checkedAt, nowMs)})`}
            >
              <ShieldCheck size={11} /> Healthy
            </span>
          )}
          {health && !health.healthy && (
            <span
              className={`badge ${health.status === 'validation_required' ? 'badge-verify' : 'badge-locked'}`}
              title={health.message}
            >
              <ShieldAlert size={11} />{' '}
              {health.status === 'tos_violation'
                ? 'Locked • Appeal'
                : health.status === 'validation_required'
                  ? 'Verify Required'
                  : health.status === 'region_restricted'
                    ? 'Region Locked'
                    : 'Health Error'}
            </span>
          )}
        </div>
      </div>

      {health && !health.healthy && (
        <div
          className={`health-alert ${health.status === 'validation_required' ? 'is-verify' : ''}`}
        >
          <div className="health-alert-body">
            <ShieldAlert size={14} className="health-alert-icon" />
            <span className="health-alert-msg">{health.message}</span>
          </div>
          {health.actionUrl && (
            <button
              className="btn-secondary compact health-action-btn"
              onClick={() => onOpenExternalUrl(health.actionUrl!)}
              title={health.actionUrl}
            >
              <ExternalLink size={11} /> {health.actionLabel || 'Open Appeal'}
            </button>
          )}
        </div>
      )}

      {account.quota?.error && (
        <div className="card-error">
          <AlertTriangle size={13} />
          <span className="card-error-text">{account.quota.error}</span>
          {account.quota.reauthRequired && (
            <button className="mini-link-btn" onClick={onReauth}>
              Re-sign in
            </button>
          )}
        </div>
      )}

      {buckets.length > 0 ? (
        <div className="quota-list">
          {buckets.map((bucket) => {
            const tone = getQuotaTone(bucket.remainingPercent);
            const resetLabel = formatResetCountdown(bucket.resetTime, nowMs);
            return (
              <div className="quota-row" key={bucket.key}>
                <div className="quota-row-top">
                  <span className="model-name">{bucket.label}</span>
                  <span className="quota-values">
                    {resetLabel && bucket.remainingPercent < 100 && (
                      <span className="reset-time" title={`Resets at ${bucket.resetTime}`}>
                        {resetLabel}
                      </span>
                    )}
                    <span className={`pct-label tone-${tone}`}>
                      {bucket.remainingPercent}%
                    </span>
                  </span>
                </div>
                <div className="progress-track">
                  <div
                    className={`progress-fill tone-${tone}`}
                    style={{ width: `${bucket.remainingPercent}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="empty-quota">
          {isRefreshing
            ? 'Fetching quota...'
            : account.quota?.error
              ? 'Quota unavailable'
              : 'Waiting to fetch quota...'}
        </div>
      )}

      <div className="card-footer">
        <span className="updated-at">
          {minPct !== null ? `Min ${minPct}% • ` : ''}
          {isRefreshing
            ? 'Refreshing...'
            : `Updated ${formatRelativeTime(account.quota?.fetchedAt, nowMs)}`}
        </span>

        <div className="card-actions">
          <button
            className="icon-btn"
            title="Check lock / service status (minimal inference probe)"
            onClick={() => onCheckHealth(account.email)}
            disabled={isCheckingHealth}
          >
            <ShieldCheck size={13} className={isCheckingHealth ? 'pulse' : ''} />
          </button>

          <button
            className="icon-btn"
            title="Refresh quota"
            onClick={() => onRefresh(account.email)}
            disabled={isRefreshing}
          >
            <RefreshCw size={13} className={isRefreshing ? 'spin' : ''} />
          </button>

          <button
            className="icon-btn danger"
            title="Remove account"
            onClick={() => onRemove(account.email)}
            disabled={anySwitching}
          >
            <Trash2 size={13} />
          </button>

          {!isActive && (
            <>
              <button
                className="icon-btn"
                title="Switch & Full Restart IDE (if window reload didn't sync all windows)"
                onClick={() => onSwitch(account.email, true)}
                disabled={anySwitching}
              >
                <Power size={13} />
              </button>
              <button
                className="btn-primary"
                onClick={() => onSwitch(account.email, false)}
                disabled={anySwitching}
                title="Switch account & reload current window (~1.5s, keeps IDE open)"
              >
                <ArrowRightLeft size={13} />
                {isSwitching ? 'Switching...' : 'Switch'}
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  );
};
