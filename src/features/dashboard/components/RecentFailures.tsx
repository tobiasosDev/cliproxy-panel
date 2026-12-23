/** The last few things that went wrong, in plain words. */

import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { RecentFailuresState } from '../hooks/useRecentFailures';
import type { RecentFailure } from '../recentFailures';
import styles from './RecentFailures.module.scss';

interface Props {
  state: RecentFailuresState;
  /** `Codex 02`, or null if the log names no account. */
  accountFor: (failure: RecentFailure) => string | null;
  time: (ms: number) => string;
}

/** Plain words for the statuses an account answers with. */
const reasonKey = (status: number): string | null => {
  if (status === 401) return 'dashboard.reason_login';
  if (status === 429) return 'dashboard.reason_limit';
  return status >= 500 ? 'dashboard.reason_provider' : null;
};

export function RecentFailures({ state, accountFor, time }: Props) {
  const { t } = useTranslation();

  const describe = (failure: RecentFailure): [string, string] => {
    const { kind, status, path } = failure;
    const account = accountFor(failure);
    const code = status === null ? '' : t('dashboard.failure_status', { status });
    // A request's own status does not tell which side caused it.
    const reason = account && status !== null ? reasonKey(status) : null;
    const detail = [reason && t(reason), code].filter(Boolean).join(' · ');
    if (kind === 'attempt') {
      return [
        t('dashboard.failure_declined', { account: account ?? t('dashboard.failure_an_account') }),
        detail,
      ];
    }
    return [
      account
        ? t('dashboard.failure_account', { account })
        : t('dashboard.failure_request', { path: path ?? '' }),
      detail,
    ];
  };

  return (
    <section className={styles.card} aria-labelledby="dashboard-failures">
      <h2 id="dashboard-failures" className={styles.title}>
        {t('dashboard.failures_title')}
      </h2>
      {state.status === 'ready' && state.failures.length > 0 ? (
        <ul>
          {state.failures.map((failure) => {
            const [title, detail] = describe(failure);
            return (
              <li key={failure.id} className={styles.item}>
                <span className={styles.time}>{time(failure.atMs)}</span>
                <span className={styles.text}>
                  <span className={styles.what}>{title}</span>
                  <span className={styles.detail}>{detail}</span>
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={styles.note}>
          {state.status === 'ready' && t('dashboard.failures_none')}
          {state.status === 'loading' && t('common.loading')}
          {state.status === 'error' && t('dashboard.failures_error')}
          {state.status === 'off' && (
            <>
              {t('dashboard.failures_off')}{' '}
              <Link to="/config?field=loggingToFile">{t('dashboard.failures_turn_on')}</Link>
            </>
          )}
        </p>
      )}
    </section>
  );
}
