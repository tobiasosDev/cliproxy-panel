/**
 * What went wrong lately, read from the server log. The backend keeps no
 * failure history, so this covers only the lines passed in. Two kinds of lines
 * matter: "upstream execution failed" (one attempt on one account) and the
 * access line that closes the request with its final status.
 */

import { parseLogLine } from '@/features/logs/model/logParsing';
import { HOUR_MS } from '@/utils/time/durations';

export interface RecentFailure {
  id: string;
  atMs: number;
  /**
   * `attempt`: one account failed, the request did not end with an error
   * status. That does not prove a complete answer: a stream can still break.
   */
  kind: 'attempt' | 'request';
  /** HTTP status of the attempt, or of the request itself. */
  status: number | null;
  provider: string | null;
  /** Credential file that caused it, if the log names one. */
  authFile: string | null;
  path: string | null;
}

const ATTEMPT_MARKER = 'upstream execution failed';
/** The client closed the connection itself; nothing went wrong here. */
const CLIENT_CLOSED = 499;
/** Time zones differ by quarters of an hour at least. */
const ZONE_STEP_MS = HOUR_MS / 4;

interface Attempt {
  status: number | null;
  provider: string | null;
  authFile: string | null;
}

interface RequestTrace {
  timestamp: string;
  attempt: Attempt | null;
  final: { status: number; path: string } | null;
}

/** The log writes file names unquoted, so a name with spaces ends at the next field. */
const readAttempt = (message: string, status: number | undefined): Attempt => ({
  status: status ?? null,
  provider: message.match(/\bprovider=(\S+)/)?.[1] ?? null,
  authFile: message.match(/\bauth_file=(.*?) (?:duration=\S+ )?err=/)?.[1] ?? null,
});

const readAsUtc = (timestamp: string): number =>
  Date.parse(`${timestamp.slice(0, 19).replace(' ', 'T')}Z`);

/**
 * Log lines carry the server's local time without a zone. The response also
 * gives the newest line as a Unix time, which reveals the server's offset.
 */
function serverOffsetMs(newestTimestamp: string | undefined, latestSeconds?: number): number {
  const newest = newestTimestamp ? readAsUtc(newestTimestamp) : NaN;
  if (!latestSeconds || Number.isNaN(newest)) return -new Date().getTimezoneOffset() * 60_000;
  return Math.round((newest - latestSeconds * 1000) / ZONE_STEP_MS) * ZONE_STEP_MS;
}

export function readRecentFailures(
  lines: string[],
  limit: number,
  latestSeconds?: number
): RecentFailure[] {
  const traces = new Map<string, RequestTrace>();
  let newestTimestamp: string | undefined;
  lines.forEach((raw) => {
    const stamp = raw.match(/^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/)?.[1];
    if (stamp && (!newestTimestamp || stamp > newestTimestamp)) newestTimestamp = stamp;

    const isAttempt = raw.includes(ATTEMPT_MARKER);
    if (!isAttempt && !raw.includes(' | ')) return;
    const line = parseLogLine(raw);
    // Only requests to a model carry an id; management calls do not.
    if (!line.requestId || !line.timestamp) return;
    const trace = traces.get(line.requestId) ?? { timestamp: '', attempt: null, final: null };
    if (isAttempt) {
      trace.attempt = readAttempt(line.message, line.statusCode);
    } else if (line.path && line.statusCode) {
      trace.final = { status: line.statusCode, path: line.path.split('?')[0] };
    } else {
      return;
    }
    trace.timestamp = line.timestamp;
    // Re-insert, so the map stays ordered by each request's last line.
    traces.delete(line.requestId);
    traces.set(line.requestId, trace);
  });

  const offsetMs = serverOffsetMs(newestTimestamp, latestSeconds);
  const failures: RecentFailure[] = [];
  const seen = new Set<string>();
  for (const [id, { timestamp, attempt, final }] of Array.from(traces).reverse()) {
    if (failures.length >= limit) break;
    // Without a closing line the request is still running.
    if (!final || final.status === CLIENT_CLOSED) continue;
    const failed = final.status >= 400;
    if (!failed && !attempt) continue;
    // The last logged account is to blame only if the request ended with its status.
    const account = attempt && (!failed || attempt.status === final.status) ? attempt : null;
    const failure: RecentFailure = {
      id,
      atMs: readAsUtc(timestamp) - offsetMs,
      kind: failed ? 'request' : 'attempt',
      status: failed ? final.status : (attempt?.status ?? null),
      provider: account?.provider ?? null,
      authFile: account?.authFile ?? null,
      path: final.path,
    };
    // The same account failing the same way again adds nothing.
    const key = [failure.kind, failure.status, failure.authFile ?? failure.path].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    failures.push(failure);
  }
  return failures;
}
