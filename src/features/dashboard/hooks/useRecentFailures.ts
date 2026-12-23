/** The latest failed requests from the server log; re-read with `reloadKey`. */

import { useEffect, useMemo, useState } from 'react';
import { logsApi, type LogsResponse } from '@/services/api';
import { useAuthStore, useConfigStore } from '@/stores';
import { readRecentFailures, type RecentFailure } from '../recentFailures';

/** Tail of the log to search. A request writes one line, a failed attempt one more. */
const LOG_LINES = 2000;

export type RecentFailuresState =
  | { status: 'loading' }
  /** The server writes no log file, so there is nothing to read. */
  | { status: 'off' }
  | { status: 'error' }
  | { status: 'ready'; failures: RecentFailure[] };

export function useRecentFailures(limit: number, reloadKey: unknown): RecentFailuresState {
  const connected = useAuthStore((state) => state.connectionStatus === 'connected');
  const connection = useAuthStore((state) => state.apiBase);
  const hasConfig = useConfigStore((state) => state.config !== null);
  const loggingToFile = useConfigStore((state) => state.config?.loggingToFile ?? false);
  const [result, setResult] = useState<{ connection: string; log: LogsResponse | null } | null>(
    null
  );

  const enabled = connected && loggingToFile;
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    logsApi
      .fetchLogs({ limit: LOG_LINES }, { signal: controller.signal })
      .then((log) => setResult({ connection, log }))
      .catch(() => {
        if (controller.signal.aborted) return;
        // Keep what is on screen if a later read fails.
        setResult((current) =>
          current?.connection === connection && current.log ? current : { connection, log: null }
        );
      });
    return () => controller.abort();
  }, [connection, enabled, reloadKey]);

  return useMemo(() => {
    if (hasConfig && !loggingToFile) return { status: 'off' };
    if (!result || result.connection !== connection) return { status: 'loading' };
    if (!result.log) return { status: 'error' };
    const { lines, latestAfter } = result.log;
    return { status: 'ready', failures: readRecentFailures(lines, limit, latestAfter) };
  }, [connection, hasConfig, limit, loggingToFile, result]);
}
