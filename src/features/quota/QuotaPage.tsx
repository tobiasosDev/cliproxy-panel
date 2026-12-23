/**
 * 额度查询页：提供商 tabs + 统一卡网格。
 *
 * 保留的行为契约（重设计不改）：
 * - 现有提供商保持点击加载；Devin 首次可见时主动查询一次，不轮询；
 * - cacheGeneration 会话隔离 + request-id 去重（见 useQuotaBatchLoader）；
 * - 文件列表变化后按 provider 剪枝额度缓存（已删文件不残留）；
 * - useHeaderRefresh 单槽位：本页唯一注册者，全局刷新 = 重取文件列表。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconChevronDown, IconSearch, IconX } from '@/components/ui/icons';
import { Select } from '@/components/ui/Select';
import { Skeleton } from '@/components/ui/Skeleton';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useNow } from '@/hooks/useNow';
import { useRevealGroup } from '@/hooks/motion';
import { useThemeStore } from '@/stores';
import type { ResolvedTheme } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { ProviderTabs } from '@/features/authFiles/components/ProviderTabs';
import { QuotaHeader } from './components/QuotaHeader';
import { QuotaCard } from './components/QuotaCard';
import { QuotaTimeline } from './components/QuotaTimeline';
import { QuotaForecast } from './components/QuotaForecast';
import { QuotaLedger } from './components/QuotaLedger';
import { ProviderOverview } from './components/ProviderOverview';
import { QuotaGlance } from './components/QuotaGlance';
import { buildQuotaGlance } from './glanceModel';
import {
  CARD_ENTRANCE_BUDGET_MS,
  QUOTA_PAGE_SIZE,
  QUOTA_SORT_MODES,
  QUOTA_TAB_ORDER,
  QUOTA_VIEW_MODES,
  type QuotaSortMode,
  type QuotaTabId,
  type QuotaViewMode,
} from './constants';
import {
  buildTabCounts,
  filterEntriesByTab,
  filterEntriesBySearch,
  paginate,
  sortQuotaEntries,
  type QuotaFileEntry,
} from './logic';
import { nextRecoveryMs } from './resetSchedule';
import { QUOTA_ADAPTERS } from './providers';
import type { QuotaProviderType } from './providers/types';
import { useDevinQuotaAutoLoad } from './providers/devin/useDevinQuotaAutoLoad';
import { useQuotaActions } from './hooks/useQuotaActions';
import { useQuotaAccounts } from './hooks/useQuotaAccounts';
import { stripCredentialExtension } from './display';
import { PrivacyContext } from './privacy';
import { MeterDisplayContext } from './meterDisplay';
import { HOUR_MS } from '@/utils/time/durations';
import {
  readQuotaPreferences,
  readQuotaUiState,
  writeQuotaPreferences,
  writeQuotaUiState,
  type QuotaPreferences,
} from './uiState';
import styles from './QuotaPage.module.scss';

const SKELETON_CARD_COUNT = 6;
/** Chart heights: one provider gets room; All stacks several compact ones. */
const PROVIDER_TAB_CHART_HEIGHT = 160;
const ALL_TAB_CHART_HEIGHT = 112;
/** Phones and foldables get the at-a-glance summary; the account list folds away. */
const COMPACT_QUERY = '(max-width: 1023px)';

export function QuotaPage() {
  const { t } = useTranslation();
  const resolvedTheme: ResolvedTheme = useThemeStore((state) => state.resolvedTheme);

  const [tab, setTab] = useState<QuotaTabId>(() => readQuotaUiState()?.tab ?? 'all');
  const [sortMode, setSortMode] = useState<QuotaSortMode>(
    () => readQuotaUiState()?.sortMode ?? 'default'
  );
  const [preferences, setPreferences] = useState<QuotaPreferences>(readQuotaPreferences);
  const updatePreferences = useCallback((patch: Partial<QuotaPreferences>) => {
    setPreferences((current) => ({ ...current, ...patch }));
    writeQuotaPreferences(patch);
  }, []);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  // 页头 + tabs 的入场级联（标题 → meta → 动作 → tabs，级差 70ms）
  const revealRef = useRevealGroup<HTMLDivElement>();

  // Focus rings are for keyboard users: a mouse or touch press must not leave
  // a box around the pressed tab or button (Chrome can still match
  // :focus-visible on click after recent typing).
  const [inputMode, setInputMode] = useState<'pointer' | 'keyboard'>('pointer');
  useEffect(() => {
    const onPointer = () => setInputMode('pointer');
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Tab' || event.key.startsWith('Arrow')) setInputMode('keyboard');
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, []);

  // The same provider overview leads into the detailed account tools on every screen.
  const compact = useMediaQuery(COMPACT_QUERY);
  const [accountsOpen, setAccountsOpen] = useState(false);

  const {
    disableControls,
    sessionGeneration,
    entries,
    allEntries,
    providersWithCredentials,
    loading,
    error,
    filesReady,
    loadFiles,
    quotaByType,
    getQuota,
    clockNow,
    lastSeen,
    hydrated,
    historyFor,
    snapshotsFor,
    historyLoaded,
    batchLoading,
    loadQuota,
    refreshAll,
  } = useQuotaAccounts(preferences.forecastLookbackHours);

  useHeaderRefresh(loadFiles);

  /* ---------- 归类 / 过滤 / 排序 / 分页 ---------- */

  // 只在「最快恢复优先」下订阅分钟时钟。默认序下不门控的话，pageItems 每分钟
  // 换一次身份，会反复空转下面那个「刷新全部」的 loading 下降沿 effect。
  const tick = useNow(sortMode !== 'default');
  const sortNow = sortMode === 'default' ? 0 : tick;

  const tabCounts = useMemo(() => buildTabCounts(entries), [entries]);

  // With no credentials there is nothing to summarise: show the empty state.
  const noCredentials = !loading && filesReady && entries.length === 0;
  const showGlance = !noCredentials;
  const showAccounts = !showGlance || accountsOpen;

  // Tabs for providers with credentials only. Until this session's list has
  // loaded, show the providers seen last time so tabs don't flicker in.
  const tabIds = useMemo(
    () => [
      'all',
      ...QUOTA_TAB_ORDER.filter((type) =>
        filesReady ? (tabCounts[type] ?? 0) > 0 : preferences.knownProviders.includes(type)
      ),
    ],
    [filesReady, preferences.knownProviders, tabCounts]
  );
  const filteredEntries = useMemo(
    () => filterEntriesBySearch(filterEntriesByTab(entries, tab), search),
    [entries, tab, search]
  );
  const handleSearchChange = useCallback((value: string) => {
    setSearch(value);
    setPage(1);
  }, []);

  const resolveNextRecovery = useCallback(
    (entry: QuotaFileEntry) => nextRecoveryMs(entry.type, getQuota(entry), sortNow),
    [getQuota, sortNow]
  );
  // 排序在分页之前：否则「最快恢复」只在当前页内成立。
  const sortedEntries = useMemo(
    () => sortQuotaEntries(filteredEntries, sortMode, resolveNextRecovery),
    [filteredEntries, sortMode, resolveNextRecovery]
  );

  const { pageItems, currentPage, totalPages } = useMemo(
    () => paginate(sortedEntries, page, QUOTA_PAGE_SIZE),
    [sortedEntries, page]
  );

  // Remember which providers have credentials; leave a tab that no longer
  // has any (deleted last account, or a stale saved tab after a reload).
  useEffect(() => {
    if (!filesReady || loading || error) return;
    if (providersWithCredentials.join() !== preferences.knownProviders.join()) {
      updatePreferences({ knownProviders: providersWithCredentials });
    }
    if (tab !== 'all' && !providersWithCredentials.includes(tab)) {
      setTab('all');
      setPage(1);
      writeQuotaUiState({ tab: 'all' });
    }
  }, [
    error,
    filesReady,
    loading,
    preferences.knownProviders,
    providersWithCredentials,
    tab,
    updatePreferences,
  ]);

  const handleTabChange = useCallback((next: string) => {
    setTab(next as QuotaTabId);
    setPage(1);
    writeQuotaUiState({ tab: next as QuotaTabId });
  }, []);

  const handleSortModeChange = useCallback((next: string) => {
    setSortMode(next as QuotaSortMode);
    setPage(1);
    writeQuotaUiState({ sortMode: next as QuotaSortMode });
  }, []);

  const sortOptions = useMemo(
    () =>
      QUOTA_SORT_MODES.map((mode) => ({ value: mode, label: t(`quota_management.sort_${mode}`) })),
    [t]
  );

  const meterDisplay = useMemo(
    () => ({ mode: preferences.displayMode, atPace: new Set<string>() }),
    [preferences.displayMode]
  );

  const viewOptions = useMemo(
    () =>
      QUOTA_VIEW_MODES.map((mode) => ({ value: mode, label: t(`quota_management.view_${mode}`) })),
    [t]
  );

  // One forecast per provider: the selected tab, or every provider with
  // credentials on All. Providers are never summed together.
  const forecastGroups = useMemo(
    () =>
      (tab === 'all' ? QUOTA_TAB_ORDER : [tab])
        .map((provider) => ({ provider, entries: filterEntriesByTab(entries, provider) }))
        .filter((group) => group.entries.length > 0),
    [entries, tab]
  );
  const viewMode: QuotaViewMode = tab === 'all' ? preferences.allViewMode : preferences.viewMode;
  const handleViewModeChange = (next: string) =>
    updatePreferences(
      tab === 'all' ? { allViewMode: next as QuotaViewMode } : { viewMode: next as QuotaViewMode }
    );
  const toggleForecast = (provider: QuotaProviderType, collapsed: boolean) =>
    updatePreferences({
      collapsedForecasts: collapsed
        ? [...preferences.collapsedForecasts.filter((id) => id !== provider), provider]
        : preferences.collapsedForecasts.filter((id) => id !== provider),
    });
  const providerCounts = useMemo(() => {
    const counts: Partial<Record<QuotaProviderType, number>> = {};
    sortedEntries.forEach((entry) => {
      counts[entry.type] = (counts[entry.type] ?? 0) + 1;
    });
    return counts;
  }, [sortedEntries]);

  const { loadedCount, attentionCount } = useMemo(() => {
    let loaded = 0;
    let attention = 0;
    entries.forEach((entry) => {
      const status = quotaByType[entry.type][getQuotaCacheKey(entry.file)]?.status;
      if (status === 'success') loaded += 1;
      else if (status === 'error') attention += 1;
    });
    return { loadedCount: loaded, attentionCount: attention };
  }, [entries, quotaByType]);

  /* ---------- 加载与操作 ---------- */

  const { resettingQuotaName, refreshQuota, resetQuota } = useQuotaActions(
    disableControls,
    preferences.showEmails
  );

  useDevinQuotaAutoLoad(
    pageItems,
    disableControls || loading || batchLoading || Boolean(error) || !filesReady,
    loadQuota
  );

  const canUseActions = !disableControls && !loading && filesReady;

  const glance = useMemo(
    () => (compact && accountsOpen ? buildQuotaGlance(entries, getQuota, clockNow) : null),
    [compact, accountsOpen, entries, getQuota, clockNow]
  );

  /* ---------- 首屏卡片一次性级联入场 ----------
   * 首批数据渲染后立即翻转 cardsAnimated；已挂载的卡片在挂载时捕获过自己的
   * 延迟（QuotaCard 内 useState 初始化），后续切 tab/翻页/刷新新挂载的卡片
   * 拿到 null —— 不重播。 */

  const [cardsAnimated, setCardsAnimated] = useState(false);
  const enableCardEntrance = !cardsAnimated && !loading && pageItems.length > 0;
  useEffect(() => {
    if (enableCardEntrance) {
      setCardsAnimated(true);
    }
  }, [enableCardEntrance]);
  const cardEntranceDelay = (index: number): number | null => {
    if (!enableCardEntrance) return null;
    if (pageItems.length <= 1) return 0;
    return Math.round((index / (pageItems.length - 1)) * CARD_ENTRANCE_BUDGET_MS);
  };

  // Timeline lanes use the same label as rows and cards (no extension); it renders blurred.
  const timelineNameFor = stripCredentialExtension;

  /* ---------- 渲染 ---------- */

  const isEmpty = !loading && filteredEntries.length === 0;

  return (
    // Private values (emails, account names) blur unless revealed.
    <PrivacyContext.Provider value={preferences.showEmails}>
      <MeterDisplayContext.Provider value={meterDisplay}>
        <div className={styles.page} ref={revealRef} data-input={inputMode}>
          <QuotaHeader
            totalCount={entries.length}
            loadedCount={loadedCount}
            attentionCount={attentionCount}
            refreshing={loading || batchLoading}
            disableControls={disableControls}
            showEmails={preferences.showEmails}
            onToggleEmails={() => updatePreferences({ showEmails: !preferences.showEmails })}
            displayMode={preferences.displayMode}
            onDisplayModeChange={(displayMode) => updatePreferences({ displayMode })}
            showDisplayMode={showAccounts}
            onRefreshAll={refreshAll}
          />

          <section className={styles.workbench}>
            {/* 提供商导航与搜索工具栏分层，避免不同控件争夺视觉焦点。 */}
            {showGlance && (
              <>
                {!filesReady || (!hydrated && !entries.length) ? (
                  <div className={styles.forecasts} aria-busy="true">
                    <Skeleton height={168} rounded={14} />
                    <Skeleton height={240} rounded={14} />
                  </div>
                ) : (
                  <>
                    <ProviderOverview
                      key={sessionGeneration}
                      canRefresh={canUseActions && !batchLoading}
                      onRefresh={(entry) =>
                        void refreshQuota(entry.file, QUOTA_ADAPTERS[entry.type])
                      }
                      entries={allEntries}
                      quotaFor={getQuota}
                      nowMs={clockNow}
                      resolvedTheme={resolvedTheme}
                      snapshotsFor={snapshotsFor}
                      lookbackMs={preferences.forecastLookbackHours * HOUR_MS}
                    />
                    <button
                      type="button"
                      className={styles.accountsToggle}
                      aria-expanded={accountsOpen}
                      aria-controls="quota-accounts"
                      onClick={() => setAccountsOpen((open) => !open)}
                    >
                      <span className={styles.accountsToggleText}>
                        <span className={styles.accountsToggleTitle}>
                          {accountsOpen
                            ? t('quota_management.pool_hide_tools')
                            : t('quota_management.pool_tools')}
                        </span>
                        <span className={styles.accountsToggleHint}>
                          {t('quota_management.glance_all_accounts_hint')}
                        </span>
                      </span>
                      <IconChevronDown
                        size={16}
                        aria-hidden="true"
                        className={accountsOpen ? styles.chevronOpen : styles.chevron}
                      />
                    </button>
                    {glance && (
                      <QuotaGlance
                        glance={glance}
                        nowMs={clockNow}
                        resolvedTheme={resolvedTheme}
                        quotaFor={getQuota}
                        canUseActions={canUseActions}
                        resettingQuotaName={resettingQuotaName}
                        onRefresh={(entry) =>
                          void refreshQuota(entry.file, QUOTA_ADAPTERS[entry.type])
                        }
                        onReset={(entry) => resetQuota(entry.file, QUOTA_ADAPTERS[entry.type])}
                      />
                    )}
                  </>
                )}
              </>
            )}

            {showAccounts && (
              <div className={styles.tabsRow} data-reveal id="quota-accounts">
                <ProviderTabs
                  types={tabIds}
                  counts={tabCounts}
                  active={tab}
                  resolvedTheme={resolvedTheme}
                  onChange={handleTabChange}
                />
              </div>
            )}

            {/* A placeholder until cached quota and recorded history are both in. */}
            {showAccounts &&
              !compact &&
              !loading &&
              (!hydrated || !historyLoaded) &&
              forecastGroups.length > 0 && (
                <div className={styles.forecasts} aria-busy="true">
                  {forecastGroups.map((group) => (
                    <Skeleton
                      key={group.provider}
                      height={
                        tab === 'all' ? ALL_TAB_CHART_HEIGHT + 40 : PROVIDER_TAB_CHART_HEIGHT + 150
                      }
                      rounded={14}
                    />
                  ))}
                </div>
              )}

            {showAccounts &&
              !compact &&
              !loading &&
              hydrated &&
              historyLoaded &&
              forecastGroups.length > 0 && (
                <div className={styles.forecasts}>
                  {forecastGroups.map((group) => (
                    <QuotaForecast
                      key={group.provider}
                      provider={group.provider}
                      entries={group.entries}
                      quotaFor={getQuota}
                      history={historyFor(group.provider)}
                      snapshotsFor={snapshotsFor}
                      nowMs={clockNow}
                      resolvedTheme={resolvedTheme}
                      layout={tab === 'all' ? 'split' : 'stacked'}
                      chartHeight={tab === 'all' ? ALL_TAB_CHART_HEIGHT : PROVIDER_TAB_CHART_HEIGHT}
                      lookbackHours={preferences.forecastLookbackHours}
                      collapsed={preferences.collapsedForecasts.includes(group.provider)}
                      onLookbackHoursChange={(forecastLookbackHours) =>
                        updatePreferences({ forecastLookbackHours })
                      }
                      onCollapsedChange={(collapsed) => toggleForecast(group.provider, collapsed)}
                    />
                  ))}
                </div>
              )}

            {error && (
              <div className={styles.errorBanner} role="alert">
                {error}
              </div>
            )}

            {showAccounts && (
              <>
                <div className={styles.toolbar}>
                  <div className={styles.search}>
                    <IconSearch size={16} className={styles.searchIcon} aria-hidden="true" />
                    <input
                      ref={searchInputRef}
                      className={styles.searchInput}
                      type="search"
                      value={search}
                      onChange={(event) => handleSearchChange(event.target.value)}
                      placeholder={t('quota_management.search_placeholder')}
                      aria-label={t('quota_management.search_label')}
                    />
                    {search && (
                      <button
                        type="button"
                        className={styles.clearSearch}
                        aria-label={t('quota_management.search_clear')}
                        title={t('quota_management.search_clear')}
                        onClick={() => {
                          handleSearchChange('');
                          searchInputRef.current?.focus();
                        }}
                      >
                        <IconX size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <div className={styles.sort}>
                    <Select
                      value={viewMode}
                      options={viewOptions}
                      onChange={handleViewModeChange}
                      ariaLabel={t('quota_management.view_label')}
                      className={styles.quietSelect}
                      menuClassName={styles.quietMenu}
                      fullWidth={false}
                      size="sm"
                    />
                    <Select
                      value={sortMode}
                      options={sortOptions}
                      onChange={handleSortModeChange}
                      ariaLabel={t('quota_management.sort_label')}
                      className={styles.quietSelect}
                      menuClassName={styles.quietMenu}
                      fullWidth={false}
                      size="sm"
                    />
                  </div>
                </div>

                {loading || !hydrated ? (
                  <div className={styles.grid} aria-hidden="true">
                    {Array.from({ length: SKELETON_CARD_COUNT }, (_, index) => (
                      <Skeleton key={index} height={168} rounded={14} />
                    ))}
                  </div>
                ) : isEmpty ? (
                  <EmptyState
                    title={
                      search.trim()
                        ? t('quota_management.search_empty_title')
                        : tab === 'all'
                          ? t('quota_management.empty_title')
                          : t(`${QUOTA_ADAPTERS[tab].i18nPrefix}.empty_title`)
                    }
                    description={
                      search.trim()
                        ? t('quota_management.search_empty_desc')
                        : tab === 'all'
                          ? t('quota_management.empty_desc')
                          : t(`${QUOTA_ADAPTERS[tab].i18nPrefix}.empty_desc`)
                    }
                    action={
                      search.trim() ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleSearchChange('')}
                        >
                          {t('quota_management.search_clear')}
                        </Button>
                      ) : tab === 'all' ? undefined : (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleTabChange('all')}
                        >
                          {t('auth_files.filter_all')}
                        </Button>
                      )
                    }
                  />
                ) : viewMode === 'ledger' ? (
                  <QuotaLedger
                    entries={pageItems}
                    providerCounts={providerCounts}
                    quotaFor={getQuota}
                    resolvedTheme={resolvedTheme}
                    lastSeen={lastSeen}
                    snapshotsFor={snapshotsFor}
                    lookbackMs={preferences.forecastLookbackHours * HOUR_MS}
                    nowMs={clockNow}
                    canUseActions={canUseActions}
                    resettingQuotaName={resettingQuotaName}
                    onRefresh={(entry) => void refreshQuota(entry.file, QUOTA_ADAPTERS[entry.type])}
                    onReset={(entry) => resetQuota(entry.file, QUOTA_ADAPTERS[entry.type])}
                  />
                ) : (
                  <div className={styles.grid}>
                    {pageItems.map((entry, index) => (
                      <QuotaCard
                        key={`${entry.type}:${getQuotaCacheKey(entry.file)}`}
                        entry={entry}
                        quota={getQuota(entry)}
                        resolvedTheme={resolvedTheme}
                        canRefresh={canUseActions && !entry.file.disabled}
                        resetting={resettingQuotaName === getQuotaCacheKey(entry.file)}
                        snapshotsFor={snapshotsFor}
                        lookbackMs={preferences.forecastLookbackHours * HOUR_MS}
                        nowMs={clockNow}
                        entranceDelayMs={cardEntranceDelay(index)}
                        onRefresh={() => void refreshQuota(entry.file, QUOTA_ADAPTERS[entry.type])}
                        onReset={() => resetQuota(entry.file, QUOTA_ADAPTERS[entry.type])}
                      />
                    ))}
                  </div>
                )}

                {!loading && filteredEntries.length > QUOTA_PAGE_SIZE && (
                  <div className={styles.pagination}>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setPage(Math.max(1, currentPage - 1))}
                      disabled={currentPage <= 1}
                    >
                      {t('auth_files.pagination_prev')}
                    </Button>
                    <div className={styles.pageInfo}>
                      {t('auth_files.pagination_info', {
                        current: currentPage,
                        total: totalPages,
                        count: filteredEntries.length,
                      })}
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setPage(Math.min(totalPages, currentPage + 1))}
                      disabled={currentPage >= totalPages}
                    >
                      {t('auth_files.pagination_next')}
                    </Button>
                  </div>
                )}

                {/* 时间线只比较当前页凭证，避免大量凭证一次性生成无界泳道。 */}
                <QuotaTimeline
                  entries={pageItems}
                  quotaFor={getQuota}
                  displayNameFor={timelineNameFor}
                  resolvedTheme={resolvedTheme}
                />
              </>
            )}
          </section>
        </div>
      </MeterDisplayContext.Provider>
    </PrivacyContext.Provider>
  );
}
