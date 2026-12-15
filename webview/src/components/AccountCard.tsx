import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Coins,
  Pencil,
  Power,
  RefreshCw,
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
  isSwitching: boolean;
  anySwitching: boolean;
  nowMs: number;
  onSwitch: (email: string, restartIde?: boolean) => void;
  onRefresh: (email: string) => void;
  onRemove: (email: string) => void;
  onRenameLabel: (email: string, label: string) => void;
  onReauth: () => void;
}

export const AccountCard: React.FC<AccountCardProps> = ({
  account,
  isActive,
  isSwitching,
  anySwitching,
  nowMs,
  onSwitch,
  onRefresh,
  onRemove,
  onRenameLabel,
  onReauth,
}) => {
  const [editingLabel, setEditingLabel] = useState(false);
  const [draftLabel, setDraftLabel] = useState(account.label ?? '');
  const [refreshingSingle, setRefreshingSingle] = useState(false);

  const buckets = account.quota?.buckets ?? [];
  const minPct = getMinQuotaPercent(account);

  const handleSaveLabel = () => {
    onRenameLabel(account.email, draftLabel);
    setEditingLabel(false);
  };

  const handleRefreshClick = () => {
    setRefreshingSingle(true);
    onRefresh(account.email);
    setTimeout(() => setRefreshingSingle(false), 1200);
  };

  return (
    <article className={`account-card ${isActive ? 'is-active' : ''}`}>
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
        </div>
      </div>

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
          {account.quota?.error ? 'Quota unavailable' : 'Fetching quota...'}
        </div>
      )}

      <div className="card-footer">
        <span className="updated-at">
          {minPct !== null ? `Min ${minPct}% • ` : ''}
          Updated {formatRelativeTime(account.quota?.fetchedAt, nowMs)}
        </span>

        <div className="card-actions">
          <button
            className="icon-btn"
            title="Refresh quota"
            onClick={handleRefreshClick}
            disabled={refreshingSingle}
          >
            <RefreshCw size={13} className={refreshingSingle ? 'spin' : ''} />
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
