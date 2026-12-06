/**
 * Phone and foldable summary of the quota page: what is left per provider,
 * which accounts need a hand, and when capacity comes back. One column when
 * narrow; two panes side by side once the page is wide enough (an unfolded
 * foldable), so everything fits on one screen.
 */

import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ResolvedTheme } from '@/types';
import { resolveQuotaErrorMessage } from '@/utils/quota';
import { getQuotaCacheKey, getQuotaDisplayName } from '@/utils/quota/identity';
import { getTypeLabel } from '@/features/authFiles/constants';
import { QUOTA_ADAPTERS, type QuotaCardState } from '../providers';
import type { QuotaFileEntry } from '../logic';
import type { GlanceAttention, GlancePool, QuotaGlance as Glance } from '../glanceModel';
import { meterLabel } from '../forecast/quotaMeters';
import { formatCompactDuration, formatPercent, stripCredentialExtension } from '../display';
import { PrivateValue } from './PrivateValue';
import { ProviderIcon } from './ProviderIcon';
import styles from './QuotaGlance.module.scss';

export interface QuotaGlanceProps {
  glance: Glance;
  nowMs: number;
  resolvedTheme: ResolvedTheme;
  quotaFor: (entry: QuotaFileEntry) => QuotaCardState | undefined;
  canUseActions: boolean;
  resettingQuotaName: string | null;
  onRefresh: (entry: QuotaFileEntry) => void;
  onReset: (entry: QuotaFileEntry) => void;
  /** Rendered at the end of the second pane (the link to the full account list). */
  footer?: ReactNode;
}

const entryName = (entry: QuotaFileEntry) =>
  stripCredentialExtension(getQuotaDisplayName(entry.file));

/** Plugin credentials share one provider id; name the plugin when they agree on one. */
function providerLabel(
  t: ReturnType<typeof useTranslation>['t'],
  provider: string,
  entry?: QuotaFileEntry
) {
  if (provider === 'plugin' && entry?.file.quotaProvider) {
    return getTypeLabel(t, String(entry.file.quotaProvider));
  }
  return getTypeLabel(t, provider);
}

function poolTone(pool: GlancePool): 'ok' | 'mid' | 'low' {
  const share = pool.capacity > 0 ? pool.remaining / pool.capacity : 0;
  if (share >= 0.5) return 'ok';
  if (share >= 0.2) return 'mid';
  return 'low';
}

export function QuotaGlance(props: QuotaGlanceProps) {
  const {
    glance,
    nowMs,
    resolvedTheme,
    quotaFor,
    canUseActions,
    resettingQuotaName,
    onRefresh,
    onReset,
    footer,
  } = props;
  const { t } = useTranslation();

  const renderAttention = (item: GlanceAttention) => {
    const { entry } = item;
    const key = getQuotaCacheKey(entry.file);
    const quota = quotaFor(entry);
    const adapter = QUOTA_ADAPTERS[entry.type];
    const canReset =
      item.kind === 'exhausted' &&
      quota?.status === 'success' &&
      Boolean(adapter.resetQuota) &&
      Boolean(adapter.canResetQuota?.(quota));
    const resetting = resettingQuotaName === key;
    const detail =
      item.kind === 'error'
        ? t('quota_management.glance_error', {
            message: resolveQuotaErrorMessage(
              t,
              item.status,
              item.message || t('common.unknown_error')
            ),
          })
        : t('quota_management.glance_exhausted', {
            duration: formatCompactDuration(item.backAtMs - nowMs),
          });
    return (
      <li key={`${entry.type}:${key}`} className={styles.attentionRow}>
        <span className={styles.attentionDot} aria-hidden="true" />
        <div className={styles.rowText}>
          <p className={styles.rowTitle}>
            <span className={styles.rowProvider}>{providerLabel(t, entry.type, entry)}</span>
            <PrivateValue className={styles.rowName} value={entryName(entry)} />
          </p>
          <p className={styles.rowDetail}>{detail}</p>
        </div>
        {canReset ? (
          <button
            type="button"
            className={styles.rowAction}
            onClick={() => onReset(entry)}
            disabled={!canUseActions || resetting}
          >
            {t('codex_quota.reset_button')}
          </button>
        ) : (
          <button
            type="button"
            className={styles.rowAction}
            onClick={() => onRefresh(entry)}
            disabled={!canUseActions || quota?.status === 'loading' || entry.file.disabled}
          >
            {t('auth_files.quota_refresh_single')}
          </button>
        )}
      </li>
    );
  };

  const silentNames = glance.silent
    .map(({ provider, entry }) => providerLabel(t, provider, entry))
    .join(', ');

  return (
    <section className={styles.glance} aria-label={t('quota_management.glance_label')}>
      <div className={styles.panes}>
        <div className={styles.pane}>
          {glance.pools.length > 0 && (
            <div className={styles.block}>
              <h2 className={styles.heading}>{t('quota_management.glance_left_now')}</h2>
              <ul className={styles.tiles}>
                {glance.pools.map((pool) => {
                  const tone = poolTone(pool);
                  const share = pool.capacity > 0 ? (pool.remaining / pool.capacity) * 100 : 0;
                  return (
                    <li key={pool.provider} className={styles.tile}>
                      <ProviderIcon provider={pool.provider} resolvedTheme={resolvedTheme} />
                      <p className={styles.tileValue}>{formatPercent(pool.remaining)}</p>
                      <p className={styles.tileCapacity}>
                        {t('quota_management.glance_of_capacity', {
                          capacity: formatPercent(pool.capacity),
                        })}
                      </p>
                      <div
                        className={styles.track}
                        role="meter"
                        aria-valuemin={0}
                        aria-valuemax={pool.capacity}
                        aria-valuenow={Math.round(pool.remaining)}
                        aria-label={t('quota_management.glance_left_now')}
                      >
                        <span
                          className={`${styles.fill} ${styles[`tone_${tone}`]}`}
                          style={{ width: `${Math.min(100, Math.max(0, share))}%` }}
                        />
                      </div>
                      <p
                        className={styles.tileFooter}
                        title={t('quota_management.glance_accounts_count', {
                          count: pool.accounts,
                        })}
                      >
                        {providerLabel(t, pool.provider, pool.entry)}
                      </p>
                    </li>
                  );
                })}
              </ul>
              {silentNames && (
                <p className={styles.note}>
                  {t('quota_management.glance_silent', { providers: silentNames })}
                </p>
              )}
            </div>
          )}

          {glance.attention.length > 0 && (
            <div className={styles.block}>
              <h2 className={styles.heading}>{t('quota_management.glance_attention')}</h2>
              <ul className={styles.card}>{glance.attention.map(renderAttention)}</ul>
            </div>
          )}
        </div>

        <div className={styles.pane}>
          <div className={styles.block}>
            <h2 className={styles.heading}>{t('quota_management.glance_coming_free')}</h2>
            {glance.upcoming.length === 0 ? (
              <p className={`${styles.card} ${styles.empty}`}>
                {t('quota_management.glance_nothing_upcoming')}
              </p>
            ) : (
              <ol className={`${styles.card} ${styles.timeline}`}>
                {glance.upcoming.map((item, index) => {
                  const { meter } = item;
                  const entry = item.entries[0];
                  const others = item.entries.length - 1;
                  const far = item.atMs - nowMs > 5 * 24 * 3_600_000;
                  return (
                    <li
                      key={`${entry.type}:${getQuotaCacheKey(entry.file)}:${meter.id}`}
                      className={styles.event}
                      data-first={index === 0 || undefined}
                      data-last={index === glance.upcoming.length - 1 || undefined}
                    >
                      <span className={`${styles.when} ${far ? styles.whenFar : ''}`}>
                        {formatCompactDuration(item.atMs - nowMs)}
                      </span>
                      <span className={styles.rail} aria-hidden="true">
                        <span className={styles.node} />
                      </span>
                      <ProviderIcon provider={entry.type} resolvedTheme={resolvedTheme} size="sm" />
                      <div className={styles.rowText}>
                        <p className={styles.rowTitle}>
                          {others > 0 ? (
                            <span className={styles.rowName}>
                              {t('quota_management.glance_accounts_count', {
                                count: item.entries.length,
                              })}
                            </span>
                          ) : (
                            <PrivateValue className={styles.rowName} value={entryName(entry)} />
                          )}
                        </p>
                        <p className={styles.rowDetail}>
                          {providerLabel(t, entry.type, entry)} · {meterLabel(t, meter)}
                        </p>
                      </div>
                      <span className={styles.gain}>
                        {t('quota_management.glance_gain', { gain: formatPercent(item.gain) })}
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
          {footer}
        </div>
      </div>
    </section>
  );
}
