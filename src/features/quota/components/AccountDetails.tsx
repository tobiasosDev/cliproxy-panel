/** What a click on an account shows: who it is, every limit and a re-read. */

import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { getQuotaDisplayName } from '@/utils/quota/identity';
import {
  formatCompactDuration,
  formatDateTime,
  formatPercent,
  formatRate,
  stripCredentialExtension,
} from '../display';
import type { OutlookAccount, OutlookWindow } from '../forecast/providerOutlook';
import { meterLabel } from '../forecast/quotaMeters';
import type { QuotaFileEntry } from '../logic';
import { accountSubscription } from '../planLabels';
import type { QuotaCardState } from '../providers';
import { PrivateValue } from './PrivateValue';
import styles from './AccountDetails.module.scss';

function WindowDetails({
  value,
  label,
  nowMs,
  ready,
}: {
  value: OutlookWindow;
  label: string;
  nowMs: number;
  ready: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { reading, burn, target } = value;
  const time = reading.resetAtMs ? formatDateTime(reading.resetAtMs, i18n.language) : null;
  return (
    <div>
      <b>
        {label} · {formatPercent(reading.remaining)}
      </b>
      {time && (
        <small>
          {t('quota_management.pace_label_next_reset')} · {time}
        </small>
      )}
      {burn.runsOutAtMs ? (
        <small>
          {t('quota_management.prediction_runs_out', {
            duration: formatCompactDuration(burn.runsOutAtMs - nowMs),
            time: formatDateTime(burn.runsOutAtMs, i18n.language),
          })}
        </small>
      ) : (
        burn.unusedAtReset !== null &&
        burn.unusedAtReset > 0 && (
          <small>
            {t('quota_management.pool_leftover', { unused: formatPercent(burn.unusedAtReset) })}
          </small>
        )
      )}
      {ready && target !== null && time && (
        <small>
          {t('quota_management.pool_goal')} ·{' '}
          {t('quota_management.pool_hour', { rate: formatRate(target) })}
        </small>
      )}
    </div>
  );
}

export interface AccountDetailsProps {
  account: OutlookAccount;
  alias: string;
  quota?: QuotaCardState;
  nowMs: number;
  canRefresh: boolean;
  onRefresh: (entry: QuotaFileEntry) => void;
}

export function AccountDetails({
  account,
  alias,
  quota,
  nowMs,
  canRefresh,
  onRefresh,
}: AccountDetailsProps) {
  const { t, i18n } = useTranslation();
  const { entry, other, session, weekly, ready } = account;
  const { endsAt } = accountSubscription(t, entry, quota);
  const identity = stripCredentialExtension(getQuotaDisplayName(entry.file));
  return (
    <div className={styles.details}>
      <div className={styles.head}>
        <b>{alias}</b>
        <PrivateValue value={identity} />
        <Button
          size="sm"
          variant="secondary"
          disabled={!canRefresh || quota?.status === 'loading'}
          onClick={() => onRefresh(entry)}
        >
          {t('auth_files.quota_refresh_single')}
        </Button>
      </div>
      {endsAt !== null && (
        <small>
          {t(entry.type === 'devin' ? 'devin_quota.plan_end' : 'codex_quota.expires_label')} ·{' '}
          {formatDateTime(endsAt, i18n.language)}
        </small>
      )}
      <div className={styles.limits}>
        {other.map((m) => (
          <div key={m.id}>
            <b>
              {meterLabel(t, m)} · {formatPercent(m.remaining)}
            </b>
            {m.resetAtMs && (
              <small>
                {t('quota_management.pace_label_next_reset')} ·{' '}
                {formatDateTime(m.resetAtMs, i18n.language)}
              </small>
            )}
          </div>
        ))}
        {session && (
          <WindowDetails
            value={session}
            label={t('quota_management.pool_short')}
            nowMs={nowMs}
            ready={ready}
          />
        )}
        {weekly && (
          <WindowDetails
            value={weekly}
            label={t('quota_management.pool_weekly')}
            nowMs={nowMs}
            ready={ready}
          />
        )}
      </div>
    </div>
  );
}
