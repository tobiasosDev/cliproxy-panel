/**
 * The start page: a card per provider with its accounts, what failed lately
 * and the requests of the last hours.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconPlus, IconRefreshCw } from '@/components/ui/icons';
import { Skeleton } from '@/components/ui/Skeleton';
import { useProviderRecentRequests } from '@/components/providers/hooks/useProviderRecentRequests';
import { getTypeLabel } from '@/features/authFiles/constants';
import { useQuotaAccounts } from '@/features/quota/hooks/useQuotaAccounts';
import { useQuotaActions } from '@/features/quota/hooks/useQuotaActions';
import { resolveLocale, stripCredentialExtension } from '@/features/quota/display';
import { PrivacyContext } from '@/features/quota/privacy';
import { QUOTA_ADAPTERS } from '@/features/quota/providers';
import { readQuotaPreferences } from '@/features/quota/uiState';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { authFilesApi } from '@/services/api';
import { useNotificationStore, useThemeStore } from '@/stores';
import { getQuotaDisplayName } from '@/utils/quota/identity';
import { HOUR_MS } from '@/utils/time/durations';
import {
  buildProviderCards,
  cardWeight,
  distributeCards,
  readingTimes,
  type AccountRow,
  type ProviderCard as ProviderCardModel,
} from './accountCards';
import { ProviderCard, type CardContext } from './components/ProviderCard';
import { RecentFailures } from './components/RecentFailures';
import { RequestsChart } from './components/RequestsChart';
import { useRecentFailures } from './hooks/useRecentFailures';
import type { RecentFailure } from './recentFailures';
import { buildTraffic } from './traffic';
import styles from './DashboardPage.module.scss';

const THREE_COLUMNS = '(min-width: 1180px)';
const TWO_COLUMNS = '(min-width: 769px)';
/** Failures on the dashboard; the rest is on the requests page. */
const FAILURE_LIMIT = 3;

type ColumnItem = { kind: 'provider'; card: ProviderCardModel } | { kind: 'failures' };

const itemWeight = (item: ColumnItem) =>
  // Its rows are a little lower than an account's.
  item.kind === 'provider' ? cardWeight(item.card.rows.length) : cardWeight(FAILURE_LIMIT) - 0.5;

/** `14:30`; `Fri 14:30` on another day, or a date once a weekday is ambiguous. */
function useTimeFormats(nowMs: number) {
  const { t, i18n } = useTranslation();
  return useMemo(() => {
    const locale = resolveLocale(i18n.language);
    const options: Intl.DateTimeFormatOptions = {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    };
    const clockFormat = new Intl.DateTimeFormat(locale, options);
    const dayFormat = new Intl.DateTimeFormat(locale, { ...options, weekday: 'short' });
    const dateFormat = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
    const today = new Date(nowMs).toDateString();
    const clock = (ms: number) => clockFormat.format(ms);
    const isToday = (ms: number) => new Date(ms).toDateString() === today;
    const time = (ms: number) => {
      if (isToday(ms)) return clock(ms);
      return (Math.abs(ms - nowMs) < 6 * 24 * HOUR_MS ? dayFormat : dateFormat).format(ms);
    };
    /** Spelled out where the time is ahead: `today 23:55`. */
    const upcoming = (ms: number) =>
      isToday(ms) ? t('dashboard.today', { time: clock(ms) }) : time(ms);
    return { locale, clock, time, upcoming };
  }, [i18n.language, nowMs, t]);
}

export function DashboardPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const resolvedTheme = useThemeStore((state) => state.resolvedTheme);
  const showNotification = useNotificationStore((state) => state.showNotification);
  const [preferences] = useState(readQuotaPreferences);

  const {
    disableControls,
    files,
    allEntries,
    loading,
    error,
    filesReady,
    updatedAtMs,
    loadFiles,
    getQuota,
    clockNow,
    lastSeen,
    hydrated,
    snapshotsFor,
    historyLoaded,
    batchLoading,
    refreshAll,
  } = useQuotaAccounts(preferences.forecastLookbackHours);
  const { refreshQuota } = useQuotaActions(disableControls, preferences.showEmails);
  const {
    usageByProvider,
    isLoading: usageLoading,
    refreshRecentRequests,
  } = useProviderRecentRequests({ enabled: !disableControls });
  // Read together with the list, so both sources cover the same ten minutes.
  useEffect(() => {
    if (updatedAtMs !== null) void refreshRecentRequests();
  }, [refreshRecentRequests, updatedAtMs]);
  const failures = useRecentFailures(FAILURE_LIMIT, updatedAtMs);
  const { locale, clock, time, upcoming } = useTimeFormats(clockNow);

  // The skeleton shows once per visit; later re-reads update rows in place.
  const ready = filesReady && hydrated && historyLoaded;
  const [shown, setShown] = useState(false);
  if (ready && !shown) setShown(true);
  if (!filesReady && shown) setShown(false);

  const cards = useMemo(
    () =>
      buildProviderCards(
        allEntries,
        getQuota,
        snapshotsFor,
        clockNow,
        preferences.forecastLookbackHours * HOUR_MS
      ),
    [allEntries, clockNow, getQuota, preferences.forecastLookbackHours, snapshotsFor]
  );
  const traffic = useMemo(
    // The buckets end when they were read, not now.
    () => buildTraffic(usageByProvider, files, updatedAtMs ?? clockNow),
    [clockNow, files, updatedAtMs, usageByProvider]
  );
  const { asOfMs, outdated } = useMemo(
    () => readingTimes(cards, lastSeen, clockNow),
    [cards, clockNow, lastSeen]
  );

  // The log names an account by its file, without the folder.
  const accountNames = useMemo(() => {
    const names = new Map<string, string | null>();
    cards.forEach((card) =>
      card.rows.forEach(({ entry, number }) => {
        const baseName = entry.file.name.split('/').pop()!;
        const name = preferences.showEmails
          ? stripCredentialExtension(getQuotaDisplayName(entry.file))
          : `${getTypeLabel(t, card.name)} ${number}`;
        // Two accounts with the same file name cannot be told apart.
        names.set(baseName, names.has(baseName) ? null : name);
      })
    );
    return names;
  }, [cards, preferences.showEmails, t]);
  const accountFor = useCallback(
    ({ authFile, provider }: RecentFailure) =>
      (authFile && accountNames.get(authFile)) || (provider ? getTypeLabel(t, provider) : null),
    [accountNames, t]
  );

  const threeColumns = useMediaQuery(THREE_COLUMNS);
  const twoColumns = useMediaQuery(TWO_COLUMNS);
  const columns = useMemo(() => {
    const items: ColumnItem[] = cards.map((card) => ({ kind: 'provider', card }));
    if (threeColumns && cards.length > 0) items.push({ kind: 'failures' });
    return distributeCards(items, threeColumns ? 3 : twoColumns ? 2 : 1, itemWeight);
  }, [cards, threeColumns, twoColumns]);

  const [turningOn, setTurningOn] = useState<ReadonlySet<string>>(new Set());
  const turnOn = async (row: AccountRow, account: string) => {
    const { name, authIndex } = row.entry.file;
    setTurningOn((current) => new Set(current).add(row.id));
    try {
      await authFilesApi.setStatus(name, false, String(authIndex ?? '').trim() || undefined);
      showNotification(t('dashboard.turned_on', { account }), 'success');
      await loadFiles();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('common.unknown_error');
      showNotification(t('dashboard.turn_on_failed', { account, message }), 'error');
    } finally {
      setTurningOn((current) => {
        const next = new Set(current);
        next.delete(row.id);
        return next;
      });
    }
  };

  const context: CardContext = {
    quotaFor: getQuota,
    time: upcoming,
    outdated,
    nowMs: clockNow,
    canRefresh: !disableControls && !loading && !batchLoading,
    resolvedTheme,
    turningOn,
    onRefresh: (entry) => void refreshQuota(entry.file, QUOTA_ADAPTERS[entry.type]),
    onTurnOn: (row, alias) => void turnOn(row, alias),
  };

  const refreshing = loading || batchLoading;
  return (
    <PrivacyContext.Provider value={preferences.showEmails}>
      <div className={styles.page}>
        <header className={styles.head}>
          <h1 className={styles.title}>{t('dashboard.title')}</h1>
          <button
            type="button"
            className={styles.refresh}
            disabled={disableControls || refreshing}
            aria-label={t('dashboard.refresh')}
            title={t('dashboard.refresh')}
            data-busy={refreshing || undefined}
            onClick={refreshAll}
          >
            {asOfMs !== null && <span>{t('dashboard.updated', { time: time(asOfMs) })}</span>}
            <IconRefreshCw size={18} aria-hidden="true" />
          </button>
          <Button variant="secondary" className={styles.add} onClick={() => navigate('/oauth')}>
            <IconPlus size={17} aria-hidden="true" />
            <span className={styles.addLabel}>{t('dashboard.add_account')}</span>
          </Button>
        </header>

        {error && (
          <div className={styles.error} role="alert">
            {error}
          </div>
        )}

        {!shown && !error ? (
          <div className={styles.columns} aria-busy="true">
            <Skeleton height={520} rounded={12} />
            <Skeleton height={520} rounded={12} />
            <Skeleton height={520} rounded={12} />
          </div>
        ) : cards.length === 0 && !error ? (
          <EmptyState
            title={t(files.length ? 'dashboard.no_quota_title' : 'dashboard.empty_title')}
            description={t(files.length ? 'dashboard.no_quota_desc' : 'dashboard.empty_desc')}
            action={
              <Button onClick={() => navigate('/oauth')}>{t('dashboard.add_account')}</Button>
            }
          />
        ) : (
          <div className={styles.columns}>
            {columns.map((items, index) => (
              <div key={index} className={styles.column}>
                {items.map((item) =>
                  item.kind === 'provider' ? (
                    <ProviderCard key={item.card.key} card={item.card} context={context} />
                  ) : (
                    <RecentFailures
                      key="failures"
                      state={failures}
                      accountFor={accountFor}
                      time={time}
                    />
                  )
                )}
              </div>
            ))}
          </div>
        )}

        {(!threeColumns || cards.length === 0) && (
          <RecentFailures state={failures} accountFor={accountFor} time={time} />
        )}
        {(traffic.total > 0 || (filesReady && !usageLoading)) && (
          <RequestsChart traffic={traffic} clock={clock} locale={locale} />
        )}
      </div>
    </PrivacyContext.Provider>
  );
}
