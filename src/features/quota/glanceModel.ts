/**
 * The compact "at a glance" quota summary for phones and foldables: what is
 * left per provider now, which accounts need a hand, and when capacity comes
 * back. Pure and React-free; `nowMs` is always passed in.
 */

import { QUOTA_TAB_ORDER } from './constants';
import { SESSION_WINDOW_ID, meterForWindow } from './forecast/forecastWindows';
import {
  exhaustedUntilMs,
  meterAsOf,
  readQuotaMeters,
  type QuotaMeterReading,
} from './forecast/quotaMeters';
import type { QuotaFileEntry } from './logic';
import type { QuotaProviderType } from './providers/types';

/** Resets that give back less than this many percent points are not worth a row. */
const MIN_GAIN = 1;
/** A 5-hour refill smaller than this is routine and stays off the timeline. */
const MIN_SESSION_GAIN = 20;
/** Resets of one provider window this close together share a timeline row. */
const GROUP_MS = 60_000;
/** Upcoming resets shown; the full schedule lives in the account list. */
export const GLANCE_UPCOMING_LIMIT = 6;

export interface GlancePool {
  provider: QuotaProviderType;
  /** Percent points left across the provider's weekly windows. */
  remaining: number;
  /** 100 per account with a weekly window. */
  capacity: number;
  accounts: number;
  /** First account, for naming plugin-backed providers. */
  entry: QuotaFileEntry;
}

export type GlanceAttention =
  | { kind: 'error'; entry: QuotaFileEntry; status?: number; message?: string }
  | { kind: 'exhausted'; entry: QuotaFileEntry; backAtMs: number };

export interface GlanceUpcoming {
  /** Accounts whose window resets at this moment (first one names the row). */
  entries: QuotaFileEntry[];
  meter: QuotaMeterReading;
  atMs: number;
  /** Percent points this reset gives back, summed over the accounts. */
  gain: number;
}

export interface QuotaGlance {
  pools: GlancePool[];
  attention: GlanceAttention[];
  upcoming: GlanceUpcoming[];
  /** Providers whose accounts report no quota windows (no live numbers). */
  silent: { provider: QuotaProviderType; accounts: number; entry: QuotaFileEntry }[];
}

interface QuotaStateLike {
  status?: string;
  error?: string;
  errorStatus?: number;
}

export function buildQuotaGlance(
  entries: QuotaFileEntry[],
  quotaFor: (entry: QuotaFileEntry) => unknown,
  nowMs: number
): QuotaGlance {
  const pools: GlancePool[] = [];
  const attention: GlanceAttention[] = [];
  const upcoming: GlanceUpcoming[] = [];
  const silent: QuotaGlance['silent'] = [];

  QUOTA_TAB_ORDER.forEach((provider) => {
    const group = entries.filter((entry) => entry.type === provider);
    if (group.length === 0) return;
    let remaining = 0;
    let withWindow = 0;
    let withMeters = 0;
    let failed = 0;
    let loadedEmpty = 0;

    group.forEach((entry) => {
      const quota = quotaFor(entry) as QuotaStateLike | undefined;
      if (quota?.status === 'error') {
        failed += 1;
        attention.push({
          kind: 'error',
          entry,
          status: quota.errorStatus,
          message: quota.error,
        });
        return;
      }
      const raw = readQuotaMeters(provider, quota);
      if (raw.length === 0) {
        if (quota?.status === 'success') loadedEmpty += 1;
        return;
      }
      withMeters += 1;

      const backAtMs = exhaustedUntilMs(raw, nowMs);
      if (backAtMs !== null) attention.push({ kind: 'exhausted', entry, backAtMs });

      raw.forEach((meter) => {
        if (meter.resetAtMs === null || meter.resetAtMs <= nowMs) return;
        const gain = 100 - meter.remaining;
        if (gain < (meter.id === SESSION_WINDOW_ID ? MIN_SESSION_GAIN : MIN_GAIN)) return;
        const atMs = meter.resetAtMs;
        const shared = upcoming.find(
          (item) =>
            item.entries[0].type === provider &&
            item.meter.id === meter.id &&
            Math.abs(item.atMs - atMs) < GROUP_MS
        );
        if (shared) {
          shared.entries.push(entry);
          shared.gain += gain;
        } else {
          upcoming.push({ entries: [entry], meter, atMs, gain });
        }
      });

      const weekly = meterForWindow(
        raw.map((meter) => meterAsOf(meter, nowMs)),
        'weekly'
      );
      if (weekly) {
        withWindow += 1;
        remaining += weekly.remaining;
      }
    });

    if (withWindow > 0) {
      pools.push({
        provider,
        remaining,
        capacity: withWindow * 100,
        accounts: group.length,
        entry: group[0],
      });
    } else if (withMeters === 0 && failed === 0 && loadedEmpty > 0) {
      silent.push({ provider, accounts: group.length, entry: group[0] });
    }
  });

  attention.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'error' ? -1 : 1;
    return a.kind === 'exhausted' && b.kind === 'exhausted' ? a.backAtMs - b.backAtMs : 0;
  });
  upcoming.sort((a, b) => a.atMs - b.atMs);

  return { pools, attention, upcoming: upcoming.slice(0, GLANCE_UPCOMING_LIMIT), silent };
}
