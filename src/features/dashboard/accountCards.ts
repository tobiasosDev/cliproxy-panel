/**
 * The dashboard's provider cards: one row per account with the one word that
 * matters (use more, enough, save, ...). Pure: `nowMs` is always passed in.
 */

import { cooldownRemainingSeconds, summarizeCooldowns } from '@/features/authFiles/cooldowns';
import { QUOTA_TAB_ORDER } from '@/features/quota/constants';
import { providerBalance, type AccountBalance } from '@/features/quota/forecast/balance';
import {
  buildProviderOutlooks,
  numberAccounts,
  providerGroupKey,
  providerGroupName,
} from '@/features/quota/forecast/providerOutlook';
import type { SnapshotsFor } from '@/features/quota/hooks/useQuotaHistory';
import type { QuotaFileEntry } from '@/features/quota/logic';
import type { QuotaCardState } from '@/features/quota/providers';
import type { AuthFileItem } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { HOUR_MS } from '@/utils/time/durations';

export type AccountState =
  'more' | 'paused' | 'enough' | 'save' | 'unknown' | 'empty' | 'blocked' | 'signed_out' | 'off';

export interface AccountRow {
  id: string;
  /** Two-digit number within the provider, as on the quota page. */
  number: string;
  entry: QuotaFileEntry;
  state: AccountState;
  /** Percent left in the main window; null without a reading. */
  remaining: number | null;
  /** The next moment that matters: the reset, or when the account is back. */
  atMs: number | null;
  /** Null for accounts that are switched off. */
  balance: AccountBalance | null;
}

export interface ProviderCard {
  key: string;
  name: string;
  type: QuotaFileEntry['type'];
  rows: AccountRow[];
}

/**
 * Below this many percent left over at the reset an account counts as "enough":
 * the pace is a weekly average, so a small remainder is not worth moving work for.
 */
export const USE_MORE_MIN = 20;

const STATE_ORDER: Record<AccountState, number> = {
  more: 0,
  enough: 1,
  save: 2,
  unknown: 3,
  paused: 4,
  empty: 5,
  blocked: 6,
  signed_out: 7,
  off: 8,
};

/** Renewal failed, but the current access token is still valid. */
const STILL_WORKING = 'sign_in_required';
const SIGN_IN_REASONS = new Set(['invalid_grant', 'unauthorized']);
const SIGN_IN_MESSAGE = /invalid[_ ]grant|unauthori[sz]ed|\b401\b/i;

/**
 * The account's login is no longer accepted: only a new sign-in helps. The
 * server says so itself; the other signs are for servers that do not.
 */
export function needsSignIn(
  file: AuthFileItem,
  quota: QuotaCardState | undefined,
  nowMs: number
): boolean {
  const rejectedRead =
    quota?.status === 'error' && (quota as { errorStatus?: number }).errorStatus === 401;
  if (file.requiresSignIn) return file.renewalState !== STILL_WORKING;
  if (file.requiresSignIn === false) return file.unavailable === true && rejectedRead;
  if (rejectedRead) return true;
  const snapshot = file.cooldownSnapshot;
  const rejected = snapshot?.records?.some(
    (record) =>
      record.scope === 'credential' &&
      SIGN_IN_REASONS.has(record.reason) &&
      cooldownRemainingSeconds(record, snapshot.receivedAtMs, nowMs) > 0
  );
  return Boolean(rejected) || SIGN_IN_MESSAGE.test(file.statusMessage ?? '');
}

/** The proxy does not use the account now, whatever its quota says. */
const isBlocked = (file: AuthFileItem, nowMs: number): boolean =>
  file.unavailable === true ||
  Boolean(file.cooldownSnapshot && summarizeCooldowns(file.cooldownSnapshot, nowMs).credentialWide);

function stateOf(balance: AccountBalance, nowMs: number): Pick<AccountRow, 'state' | 'atMs'> {
  const { account, kind, amount, remaining, resetAtMs, usableAtMs, pausedUntilMs } = balance;
  if (kind === 'empty') {
    const spent = usableAtMs !== null || (remaining !== null && remaining <= 0);
    return { state: spent ? 'empty' : 'blocked', atMs: usableAtMs };
  }
  // Only the 5-hour limit is spent.
  if (account.empty) return { state: 'paused', atMs: pausedUntilMs };
  if (kind === 'unknown' && isBlocked(account.entry.file, nowMs)) {
    return { state: 'blocked', atMs: null };
  }
  if (kind === 'short') return { state: 'save', atMs: resetAtMs };
  if (kind === 'waste' && amount >= USE_MORE_MIN) return { state: 'more', atMs: resetAtMs };
  if (kind === 'unknown') return { state: 'unknown', atMs: resetAtMs };
  return { state: 'enough', atMs: resetAtMs };
}

const byTime = (a: number | null, b: number | null) => (a ?? Infinity) - (b ?? Infinity);

function compareRows(a: AccountRow, b: AccountRow): number {
  if (a.state !== b.state) return STATE_ORDER[a.state] - STATE_ORDER[b.state];
  // Of the accounts to save, the one that runs dry first comes first.
  const time =
    a.state === 'save'
      ? byTime(a.balance?.runsOutAtMs ?? null, b.balance?.runsOutAtMs ?? null)
      : byTime(a.atMs, b.atMs);
  return time || a.number.localeCompare(b.number);
}

export function buildProviderCards(
  entries: QuotaFileEntry[],
  quotaFor: (entry: QuotaFileEntry) => QuotaCardState | undefined,
  snapshotsFor: SnapshotsFor,
  nowMs: number,
  lookbackMs: number
): ProviderCard[] {
  const cards = new Map<string, ProviderCard>();
  buildProviderOutlooks(entries, quotaFor, snapshotsFor, nowMs, lookbackMs).forEach((outlook) => {
    const rows = providerBalance(outlook, nowMs).accounts.map((balance): AccountRow => {
      const { id, number, entry } = balance.account;
      const signedOut = needsSignIn(entry.file, quotaFor(entry), nowMs);
      return {
        id,
        number,
        entry,
        remaining: balance.remaining,
        balance,
        ...(signedOut ? { state: 'signed_out', atMs: null } : stateOf(balance, nowMs)),
      };
    });
    cards.set(outlook.key, { key: outlook.key, name: outlook.name, type: outlook.type, rows });
  });

  // The outlook skips accounts that are off.
  const numbers = numberAccounts(entries);
  entries
    .filter((entry) => entry.file.disabled)
    .forEach((entry) => {
      const key = providerGroupKey(entry);
      const card = cards.get(key) ?? {
        key,
        name: providerGroupName(entry),
        type: entry.type,
        rows: [],
      };
      card.rows.push({
        id: getQuotaCacheKey(entry.file),
        number: numbers.get(getQuotaCacheKey(entry.file))!,
        entry,
        state: 'off',
        remaining: null,
        atMs: null,
        balance: null,
      });
      cards.set(key, card);
    });

  return Array.from(cards.values())
    .map((card) => ({ ...card, rows: [...card.rows].sort(compareRows) }))
    .sort(
      (a, b) =>
        b.rows.length - a.rows.length ||
        QUOTA_TAB_ORDER.indexOf(a.type) - QUOTA_TAB_ORDER.indexOf(b.type) ||
        a.name.localeCompare(b.name)
    );
}

/** A reading older than this gets its own time on the row. */
const OUTDATED_MS = HOUR_MS;

/**
 * How old the numbers on screen are. `asOfMs` is the oldest reading that is
 * still recent; older ones (a provider that cannot be read) are named per row.
 */
export function readingTimes(
  cards: ProviderCard[],
  lastSeen: Record<string, number>,
  nowMs: number
): { asOfMs: number | null; outdated: Map<string, number> } {
  const outdated = new Map<string, number>();
  const recent: number[] = [];
  cards.forEach((card) =>
    card.rows.forEach((row) => {
      const readAt = lastSeen[row.id];
      if (!readAt || row.remaining === null) return;
      if (nowMs - readAt > OUTDATED_MS) outdated.set(row.id, readAt);
      else recent.push(readAt);
    })
  );
  const asOfMs = recent.length ? Math.min(...recent) : Math.max(0, ...outdated.values()) || null;
  return { asOfMs, outdated };
}

/** A card's height in rows, header included. */
export const cardWeight = (rows: number): number => rows + 0.7;

/**
 * Spread cards over columns: the tallest first, each into the shortest column
 * so far. Within a column the given order stays. Heights depend on the number
 * of accounts only, so cards keep their place when the numbers change.
 */
export function distributeCards<T>(
  cards: T[],
  columnCount: number,
  weightOf: (card: T) => number
): T[][] {
  const columns = Array.from({ length: Math.max(1, columnCount) }, () => ({
    weight: 0,
    indexes: [] as number[],
  }));
  cards
    .map((card, index) => ({ index, weight: weightOf(card) }))
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .forEach(({ index, weight }) => {
      const target = columns.reduce((best, column) =>
        column.weight < best.weight ? column : best
      );
      target.indexes.push(index);
      target.weight += weight;
    });
  return columns
    .filter((column) => column.indexes.length > 0)
    .map((column) => column.indexes.sort((a, b) => a - b).map((index) => cards[index]));
}
