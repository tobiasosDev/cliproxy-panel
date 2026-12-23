/**
 * The credential list with its quota, shared by the dashboard and the quota
 * page: loads and polls the list, hydrates cached quota, reads recorded
 * history and refreshes stale accounts once per visit.
 *
 * Contracts kept from the quota page:
 * - cacheGeneration isolates sessions; superseded responses are dropped;
 * - quota of credentials that left the list is pruned per provider.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { authFilesApi } from '@/services/api';
import { useNow } from '@/hooks/useNow';
import { useAuthStore, useQuotaStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { DAY_MS, HOUR_MS } from '@/utils/time/durations';
import { QUOTA_STALE_MS, QUOTA_TAB_ORDER } from '../constants';
import {
  canRefreshQuotaAfterList,
  classifyDisabledFiles,
  classifyQuotaFiles,
  type QuotaFileEntry,
} from '../logic';
import { QUOTA_ADAPTERS, getQuotaSetter, type QuotaCardState } from '../providers';
import type { QuotaProviderType } from '../providers/types';
import { quotaObservedAt, useQuotaCache } from './useQuotaCache';
import { useQuotaBatchLoader } from './useQuotaBatchLoader';
import { useQuotaHistory } from './useQuotaHistory';

/** Background re-read of the credential list (passive quota snapshots). */
const FILES_POLL_MS = 2 * 60_000;
/** Slower re-read while the tab is in the background (browsers throttle timers anyway). */
const FILES_POLL_HIDDEN_MS = 5 * 60_000;
/** Live re-read of accounts while a page stays open: only some report passively. */
const LIVE_REREAD_MS = 30 * 60_000;

export function useQuotaAccounts(lookbackHours: number) {
  const { t } = useTranslation();
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const connection = useAuthStore((state) => state.apiBase);
  const disableControls = connectionStatus !== 'connected';

  const [files, setFiles] = useState<AuthFileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  /** When the list on screen was read. */
  const [updatedAtMs, setUpdatedAtMs] = useState<number | null>(null);

  /* ---------- 文件列表 ---------- */

  const sessionGeneration = useQuotaStore((state) => state.cacheGeneration);
  const [filesGeneration, setFilesGeneration] = useState<number | null>(null);
  const listRequestRef = useRef(0);
  const loadFiles = useCallback(async () => {
    const requestId = ++listRequestRef.current;
    if (connectionStatus !== 'connected') {
      setFiles([]);
      setFilesGeneration(null);
      setUpdatedAtMs(null);
      setLoading(false);
      return;
    }
    const isCurrent = () =>
      requestId === listRequestRef.current &&
      sessionGeneration === useQuotaStore.getState().cacheGeneration;
    setLoading(true);
    setError('');
    try {
      const data = await authFilesApi.list();
      if (!isCurrent()) return;
      setFiles(data?.files || []);
      setFilesGeneration(sessionGeneration);
      setUpdatedAtMs(Date.now());
    } catch (err: unknown) {
      if (!isCurrent()) return;
      const message = err instanceof Error ? err.message : t('notification.refresh_failed');
      setError(message);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [connectionStatus, sessionGeneration, t]);

  /* ---------- 后台轮询凭证列表 ----------
   * Re-read the credential list every FILES_POLL_MS while the page is
   * visible, and every FILES_POLL_HIDDEN_MS while the tab is in the
   * background (the user is typically working in a terminal then, which is
   * exactly the usage worth recording). The list carries the server's passive
   * quota snapshot, so no upstream provider is called. An explicit load in
   * flight or started meanwhile always wins. */

  const loadingRef = useRef(loading);
  useEffect(() => {
    loadingRef.current = loading;
  }, [loading]);
  const lastPollRef = useRef(0);
  const pollFiles = useCallback(async () => {
    if (connectionStatus !== 'connected' || loadingRef.current) return;
    const requestId = listRequestRef.current;
    lastPollRef.current = Date.now();
    try {
      const data = await authFilesApi.list();
      if (
        requestId !== listRequestRef.current ||
        sessionGeneration !== useQuotaStore.getState().cacheGeneration
      ) {
        return;
      }
      setFiles(data?.files || []);
      setFilesGeneration(sessionGeneration);
      setUpdatedAtMs(Date.now());
      // A read that works again ends an earlier failure.
      setError('');
    } catch {
      // Quiet by design: the next poll or an explicit refresh reports errors.
    }
  }, [connectionStatus, sessionGeneration]);

  useEffect(() => {
    if (connectionStatus !== 'connected') return;
    const pollIfDue = () => {
      const interval =
        document.visibilityState === 'visible' ? FILES_POLL_MS : FILES_POLL_HIDDEN_MS;
      if (Date.now() - lastPollRef.current >= interval - 5_000) void pollFiles();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') pollIfDue();
    };
    const timer = window.setInterval(pollIfDue, FILES_POLL_MS);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [connectionStatus, pollFiles]);

  useEffect(() => {
    void loadFiles();
    return () => {
      listRequestRef.current += 1;
    };
  }, [loadFiles]);

  /* ---------- 额度缓存 ---------- */

  const antigravityQuota = useQuotaStore((state) => state.antigravityQuota);
  const claudeQuota = useQuotaStore((state) => state.claudeQuota);
  const codexQuota = useQuotaStore((state) => state.codexQuota);
  const devinQuota = useQuotaStore((state) => state.devinQuota);
  const kimiQuota = useQuotaStore((state) => state.kimiQuota);
  const metaQuota = useQuotaStore((state) => state.metaQuota);
  const pluginQuota = useQuotaStore((state) => state.pluginQuota);
  const xaiQuota = useQuotaStore((state) => state.xaiQuota);

  const quotaByType = useMemo<Record<QuotaProviderType, Record<string, QuotaCardState>>>(
    () =>
      ({
        antigravity: antigravityQuota,
        claude: claudeQuota,
        codex: codexQuota,
        devin: devinQuota,
        kimi: kimiQuota,
        meta: metaQuota,
        plugin: pluginQuota,
        xai: xaiQuota,
      }) as unknown as Record<QuotaProviderType, Record<string, QuotaCardState>>,
    [
      antigravityQuota,
      claudeQuota,
      codexQuota,
      devinQuota,
      kimiQuota,
      metaQuota,
      pluginQuota,
      xaiQuota,
    ]
  );

  const getQuota = useCallback(
    (entry: QuotaFileEntry): QuotaCardState | undefined =>
      quotaByType[entry.type][getQuotaCacheKey(entry.file)],
    [quotaByType]
  );

  const entries = useMemo(() => classifyQuotaFiles(files), [files]);
  /** Including accounts that are off: their numbers stay reserved. */
  const allEntries = useMemo(() => [...entries, ...classifyDisabledFiles(files)], [entries, files]);
  /** This session's list is in (as opposed to the previous connection's). */
  const filesReady = filesGeneration === sessionGeneration;
  const providersWithCredentials = useMemo(
    () => QUOTA_TAB_ORDER.filter((type) => entries.some((entry) => entry.type === type)),
    [entries]
  );

  /* ---------- 缓存与历史 ----------
   * Rows hydrate from the server's passive snapshot or the panel's own cache
   * before any live read; the panel records its own history (the backend
   * keeps none). */

  const clockNow = useNow();
  const {
    lastSeen,
    revision: historyRevision,
    hydrated,
  } = useQuotaCache(entries, getQuota, connection);
  const [seedRevision, setSeedRevision] = useState(0);
  useEffect(() => {
    if (!import.meta.env.DEV || import.meta.env.VITE_QUOTA_MOCK !== '1' || !connection) return;
    void import('../dev/seedHistory')
      .then(({ seedMockHistory }) => seedMockHistory(connection))
      .then(() => setSeedRevision((value) => value + 1));
  }, [connection]);

  // Recorded history for every provider with credentials, shared by every
  // view of an account (one rate rule everywhere).
  const {
    historyFor,
    snapshotsFor,
    loaded: historyLoaded,
  } = useQuotaHistory(
    connection,
    providersWithCredentials,
    clockNow - Math.max(7 * DAY_MS, lookbackHours * HOUR_MS),
    historyRevision + seedRevision
  );

  // 剪枝：文件列表落定后，各 provider 缓存只保留仍存在的凭证
  useEffect(() => {
    if (loading || error || !filesReady) return;
    const survivorsByType = new Map<QuotaProviderType, Set<string>>(
      QUOTA_TAB_ORDER.map((type) => [type, new Set<string>()])
    );
    entries.forEach((entry) => survivorsByType.get(entry.type)?.add(getQuotaCacheKey(entry.file)));

    QUOTA_TAB_ORDER.forEach((type) => {
      const survivors = survivorsByType.get(type) ?? new Set<string>();
      const setQuota = getQuotaSetter(QUOTA_ADAPTERS[type]);
      setQuota((prev) => {
        const staleKeys = Object.keys(prev).filter((name) => !survivors.has(name));
        if (staleKeys.length === 0) return prev;
        const next = { ...prev };
        staleKeys.forEach((name) => delete next[name]);
        return next;
      });
    });
  }, [entries, error, filesReady, loading]);

  /* ---------- 加载 ---------- */

  const { batchLoading, loadQuota } = useQuotaBatchLoader();

  const pendingRefreshRef = useRef<number | null>(null);
  const prevLoadingRef = useRef(loading);

  // 刷新全部：先重取文件列表，待其落定（loading 下降沿）再批量拉额度
  const refreshAll = useCallback(() => {
    if (disableControls) return;
    pendingRefreshRef.current = sessionGeneration;
    void loadFiles();
  }, [disableControls, loadFiles, sessionGeneration]);

  useEffect(() => {
    const wasLoading = prevLoadingRef.current;
    prevLoadingRef.current = loading;

    const requestedSession = pendingRefreshRef.current;
    if (requestedSession === null) return;
    if (requestedSession !== sessionGeneration) {
      pendingRefreshRef.current = null;
      return;
    }
    if (loading || !wasLoading) return;

    pendingRefreshRef.current = null;
    if (
      canRefreshQuotaAfterList(
        requestedSession,
        sessionGeneration,
        filesGeneration,
        Boolean(error),
        disableControls
      )
    ) {
      void loadQuota(entries, { keepExisting: true });
    }
  }, [disableControls, error, filesGeneration, loading, loadQuota, entries, sessionGeneration]);

  // Page entry: refresh in the background all accounts with data missing or
  // older than QUOTA_STALE_MS, then again every LIVE_REREAD_MS while the page
  // is visible. Accounts that join later (switched on, added) get their first
  // read right away. Cached rows stay on screen and update in place.
  const attemptsRef = useRef({ generation: -1, at: new Map<string, number>() });
  useEffect(() => {
    if (!hydrated || loading || batchLoading || Boolean(error) || disableControls) return;
    if (!filesReady) return;
    if (attemptsRef.current.generation !== sessionGeneration) {
      attemptsRef.current = { generation: sessionGeneration, at: new Map() };
    }
    const attempts = attemptsRef.current.at;
    const now = Date.now();
    const visible = document.visibilityState === 'visible';
    const due = entries.filter((entry) => {
      const attemptedAt = attempts.get(getQuotaCacheKey(entry.file));
      return attemptedAt === undefined || (visible && now - attemptedAt >= LIVE_REREAD_MS);
    });
    due.forEach((entry) => attempts.set(getQuotaCacheKey(entry.file), now));
    const stale = due.filter((entry) => {
      const quota = getQuota(entry);
      if (quota?.status === 'loading') return false;
      const observedAt = quotaObservedAt(quota);
      return observedAt === null || now - observedAt > QUOTA_STALE_MS;
    });
    if (stale.length === 0) return;
    void loadQuota(stale, { keepExisting: true }).then((started) => {
      // Another batch holds them: look again once its results are in.
      if (!started) stale.forEach((entry) => attempts.delete(getQuotaCacheKey(entry.file)));
    });
  }, [
    batchLoading,
    clockNow,
    disableControls,
    error,
    filesReady,
    getQuota,
    hydrated,
    loadQuota,
    loading,
    entries,
    sessionGeneration,
  ]);

  return {
    disableControls,
    sessionGeneration,
    files,
    entries,
    allEntries,
    providersWithCredentials,
    loading,
    error,
    filesReady,
    updatedAtMs,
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
  };
}
