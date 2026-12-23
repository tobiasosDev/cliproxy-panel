import { describe, expect, test } from 'bun:test';
import {
  buildProviderCards,
  cardWeight,
  distributeCards,
  needsSignIn,
  readingTimes,
} from '@/features/dashboard/accountCards';
import { classifyDisabledFiles, type QuotaFileEntry } from '@/features/quota/logic';
import type { QuotaCardState } from '@/features/quota/providers';
import { normalizeAuthFilesResponse } from '@/services/api/authFiles';
import type { AuthFileItem } from '@/types';
import { HOUR_MS } from '@/utils/time/durations';

const now = Date.UTC(2026, 11, 22, 13, 30);
const at = (hours: number) => now + hours * HOUR_MS;

/** A window `hours` before its reset with `used` percent spent. */
const limit = (id: string, periodHours: number, used: number, hours: number) => ({
  id,
  periodHours,
  usedPercent: used,
  resetAtMs: at(hours),
});
const weekly = (used: number, hours: number) => limit('weekly', 168, used, hours);
const quota = (...windows: object[]) =>
  ({ status: 'success', windows }) as unknown as QuotaCardState;

interface Account {
  type?: QuotaFileEntry['type'];
  quota?: QuotaCardState;
  file?: Partial<AuthFileItem>;
}

function cards(accounts: Record<string, Account>) {
  const entries = Object.entries(accounts).map(
    ([name, { type = 'codex', file }]): QuotaFileEntry => ({ type, file: { name, type, ...file } })
  );
  return buildProviderCards(
    entries,
    (entry) => accounts[entry.file.name].quota,
    () => [],
    now,
    24 * HOUR_MS
  );
}

const states = (card: ReturnType<typeof cards>[number]) =>
  card.rows.map((row) => [row.entry.file.name, row.state]);

describe('dashboard account rows', () => {
  test('puts one word on every account and sorts by what to do', () => {
    const [codex] = cards({
      // 84 h in, 84 % spent: dry after 16 h, long before the reset.
      busy: { quota: quota(weekly(84, 84)) },
      empty: { quota: quota(weekly(100, 27)) },
      // 84 h in, 42 % spent: 16 % left over, not worth moving work for.
      fine: { quota: quota(weekly(42, 84)) },
      // 84 h in, 10 % spent: 80 % left over.
      idle: { quota: quota(weekly(10, 84)) },
      off: { file: { disabled: true } },
      soon: { quota: quota(weekly(40, 9)) },
    });
    expect(states(codex)).toEqual([
      ['soon', 'more'],
      ['idle', 'more'],
      ['fine', 'enough'],
      ['busy', 'save'],
      ['empty', 'empty'],
      ['off', 'off'],
    ]);
    expect(codex.rows[0].remaining).toBe(60);
    expect(codex.rows[0].atMs).toBe(at(9));
    expect(codex.rows[4].atMs).toBe(at(27));
  });

  test('pauses an account whose 5-hour limit is spent until that window resets', () => {
    const [codex] = cards({
      a: { quota: quota(weekly(10, 84), limit('five-hour', 5, 100, 2)) },
    });
    expect(codex.rows[0]).toMatchObject({ state: 'paused', atMs: at(2), remaining: 90 });
  });

  test('says paused, empty or blocked even without a reset time', () => {
    const spent = (id: string, periodHours: number) => ({
      ...limit(id, periodHours, 100, 0),
      resetAtMs: null,
    });
    const [codex] = cards({
      a: { quota: quota(weekly(10, 84), spent('five-hour', 5)) },
      b: { quota: quota(spent('weekly', 168)) },
      c: { file: { unavailable: true } },
    });
    expect(states(codex)).toEqual([
      ['a', 'paused'],
      ['b', 'empty'],
      ['c', 'blocked'],
    ]);
  });

  test('keeps every number when an account is switched off', () => {
    const numbers = (disabled: boolean) => {
      const [codex] = cards({
        a: { quota: quota(weekly(10, 84)), file: { disabled } },
        b: { quota: quota(weekly(10, 84)) },
        c: { quota: quota(weekly(10, 80)) },
      });
      return Object.fromEntries(codex.rows.map((row) => [row.entry.file.name, row.number]));
    };
    expect(numbers(false)).toEqual({ a: '01', b: '02', c: '03' });
    expect(numbers(true)).toEqual(numbers(false));
  });

  test('separates a lost login from other read errors', () => {
    const error = (errorStatus: number) =>
      ({ status: 'error', error: 'x', errorStatus }) as unknown as QuotaCardState;
    const [codex] = cards({
      a: { quota: error(401) },
      b: { quota: error(503) },
    });
    expect(states(codex)).toEqual([
      ['b', 'unknown'],
      ['a', 'signed_out'],
    ]);
  });

  test('orders cards by size, then by the usual provider order', () => {
    const all = cards({
      x: { type: 'xai' },
      k: { type: 'kimi' },
      c1: {},
      c2: {},
    });
    expect(all.map((card) => card.type)).toEqual(['codex', 'xai', 'kimi']);
  });
});

describe('needsSignIn', () => {
  const file = (extra: Partial<AuthFileItem>): AuthFileItem => ({ name: 'a', ...extra });
  const cooldown = (reason: string, scope: 'credential' | 'model', remainingSeconds = 60) =>
    file({
      cooldownSnapshot: {
        receivedAtMs: now,
        records: [{ scope, reason, retryAt: '', remainingSeconds }],
      },
    });

  test('trusts the server when it says so', () => {
    const [on, off] = normalizeAuthFilesResponse({
      files: [
        { name: 'a', requires_sign_in: true },
        { name: 'b', requires_sign_in: false, status_message: 'invalid grant (retrying)' },
      ],
    }).files;
    expect(needsSignIn(on, undefined, now)).toBe(true);
    expect(needsSignIn(off, undefined, now)).toBe(false);
  });

  test('keeps an account whose renewal failed while its token still works', () => {
    const [valid, expired] = normalizeAuthFilesResponse({
      files: [
        { name: 'a', requires_sign_in: true, renewal_state: 'sign_in_required' },
        { name: 'b', requires_sign_in: true, renewal_state: 'expired_sign_in_required' },
      ],
    }).files;
    expect(needsSignIn(valid, undefined, now)).toBe(false);
    expect(needsSignIn(expired, undefined, now)).toBe(true);
  });

  test('reads the cooldown reason of the whole credential', () => {
    expect(needsSignIn(cooldown('invalid_grant', 'credential'), undefined, now)).toBe(true);
    expect(needsSignIn(cooldown('unauthorized', 'model'), undefined, now)).toBe(false);
    expect(needsSignIn(cooldown('quota', 'credential'), undefined, now)).toBe(false);
    expect(needsSignIn(cooldown('invalid_grant', 'credential', 0), undefined, now)).toBe(false);
  });

  test('reads the server message', () => {
    expect(needsSignIn(file({ statusMessage: 'token: invalid_grant' }), undefined, now)).toBe(true);
    expect(needsSignIn(file({ statusMessage: '429 Too Many Requests' }), undefined, now)).toBe(
      false
    );
  });
});

describe('readingTimes', () => {
  const all = cards({
    a: { quota: quota(weekly(10, 84)) },
    b: { quota: quota(weekly(10, 84)) },
    c: { file: { disabled: true } },
  });

  test('shows the oldest recent reading and names older ones', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(
      (name) => all[0].rows.find((row) => row.entry.file.name === name)!.id
    );
    const seen = { [a]: at(-0.1), [b]: at(-0.5), [c]: at(-90) };
    expect(readingTimes(all, seen, now)).toEqual({ asOfMs: at(-0.5), outdated: new Map() });
    expect(readingTimes(all, { ...seen, [b]: at(-5) }, now)).toEqual({
      asOfMs: at(-0.1),
      outdated: new Map([[b, at(-5)]]),
    });
    expect(readingTimes(all, {}, now).asOfMs).toBeNull();
  });
});

describe('distributeCards', () => {
  const spread = (sizes: number[], columns: number) => distributeCards(sizes, columns, cardWeight);

  test('balances the columns and keeps the order within each', () => {
    // The last card (3) is placed early but stays at the bottom of its column.
    expect(spread([6, 3, 2, 1, 1, 3], 3)).toEqual([[6], [3, 2], [1, 1, 3]]);
  });

  test('keeps the order in one column and drops empty ones', () => {
    expect(spread([3, 2, 1], 1)).toEqual([[3, 2, 1]]);
    expect(spread([3], 3)).toEqual([[3]]);
  });
});

describe('classifyDisabledFiles', () => {
  test('finds the provider of accounts that are off', () => {
    const files: AuthFileItem[] = [
      { name: 'on.json', type: 'codex' },
      { name: 'off.json', type: 'codex', disabled: true },
      { name: 'other.json', type: 'vertex', disabled: true },
    ];
    expect(classifyDisabledFiles(files)).toEqual([{ file: files[1], type: 'codex' }]);
  });
});
