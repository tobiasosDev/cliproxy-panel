/** Requests per ten minutes as plain bars; hover a bar for its numbers. */

import { useTranslation } from 'react-i18next';
import { BUCKET_MINUTES, successPercent, type Traffic } from '../traffic';
import styles from './RequestsChart.module.scss';

export function RequestsChart({
  traffic,
  clock,
  locale,
}: {
  traffic: Traffic;
  /** `14:30` */
  clock: (ms: number) => string;
  locale?: string;
}) {
  const { t } = useTranslation();
  const { buckets, total, failed, peak } = traffic;
  const number = (value: number) => value.toLocaleString(locale);
  const summary = t('dashboard.requests_summary', {
    total: number(total),
    percent: successPercent(traffic),
  });
  const first = buckets[0];
  const title =
    first && total > 0
      ? t('dashboard.requests_title', { time: clock(first.startMs) })
      : t('dashboard.requests_heading');

  return (
    <section className={styles.card} aria-labelledby="dashboard-requests">
      <div className={styles.head}>
        <h2 id="dashboard-requests" className={styles.title}>
          {title}
        </h2>
        {total > 0 && <span className={styles.summary}>{summary}</span>}
      </div>
      {total === 0 ? (
        <p className={styles.summary}>{t('dashboard.requests_none')}</p>
      ) : (
        <>
          <div
            className={styles.bars}
            role="img"
            aria-label={`${summary} (${t('dashboard.requests_failed', { count: failed })})`}
          >
            {buckets.map((bucket) => {
              const sum = bucket.success + bucket.failed;
              return (
                <span
                  key={bucket.startMs}
                  className={styles.bucket}
                  title={t('dashboard.requests_bucket', {
                    from: clock(bucket.startMs),
                    to: clock(bucket.startMs + BUCKET_MINUTES * 60_000),
                    total: number(sum),
                    failed: number(bucket.failed),
                  })}
                >
                  <i style={{ height: sum > 0 ? `max(3px, ${(sum / peak) * 100}%)` : 0 }} />
                </span>
              );
            })}
          </div>
          <div className={styles.axis} aria-hidden="true">
            <span>{clock(first.startMs)}</span>
            <span>{clock(buckets[buckets.length - 1].startMs)}</span>
          </div>
        </>
      )}
    </section>
  );
}
