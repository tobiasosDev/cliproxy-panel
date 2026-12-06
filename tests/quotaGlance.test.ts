import { describe, expect, test } from 'bun:test';
import { buildQuotaGlance } from '@/features/quota/glanceModel';
import type { QuotaFileEntry } from '@/features/quota/logic';
import type { QuotaProviderType } from '@/features/quota/providers/types';
import type { AuthFileItem } from '@/types';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 6, 9, 0);

const entry = (type: QuotaProviderType, name: string): QuotaFileEntry => ({
  type,
  file: { name: `${name}.json`, type } as AuthFileItem,
});

interface Window {
  id: string;
  used: number;
  resetIn: number;
  period: number;
}

const windows = (...list: Window[]) => ({
  status: 'success',
  windows: list.map((w) => ({
    id: w.id,
    label: w.id,
    usedPercent: w.used,
    resetAtMs: NOW + w.resetIn * HOUR,
    periodHours: w.period,
  })),
});

const weekly = (used: number, resetIn: number, id = 'seven-day') => ({
  id,
  used,
  resetIn,
  period: 168,
});
const session = (used: number, resetIn: number) => ({
  id: 'five-hour',
  used,
  resetIn,
  period: 5,
});

describe('buildQuotaGlance', () => {
  test('sums what is left per provider over accounts with a weekly window', () => {
    const max = entry('claude', 'max');
    const team = entry('claude', 'team');
    const broken = entry('claude', 'broken');
    const quotas = new Map<QuotaFileEntry, unknown>([
      [max, windows(weekly(91, 6))],
      [team, windows(weekly(0, 150), session(0, 3))],
      [broken, { status: 'error', error: 'Rate limited', errorStatus: 429 }],
    ]);
    const glance = buildQuotaGlance([max, team, broken], (e) => quotas.get(e), NOW);

    expect(glance.pools).toHaveLength(1);
    expect(glance.pools[0]).toMatchObject({
      provider: 'claude',
      remaining: 109,
      capacity: 200,
      accounts: 3,
    });
    expect(glance.attention).toEqual([
      { kind: 'error', entry: broken, status: 429, message: 'Rate limited' },
    ]);
  });

  test('flags exhausted accounts with the moment they come back, after errors', () => {
    const team = entry('codex', 'team');
    const broken = entry('codex', 'broken');
    const quotas = new Map<QuotaFileEntry, unknown>([
      [team, windows(weekly(100, 94, 'weekly'), session(0, 5))],
      [broken, { status: 'error', error: 'boom' }],
    ]);
    const glance = buildQuotaGlance([team, broken], (e) => quotas.get(e), NOW);

    expect(glance.attention.map((item) => item.kind)).toEqual(['error', 'exhausted']);
    expect(glance.attention[1]).toMatchObject({ entry: team, backAtMs: NOW + 94 * HOUR });
  });

  test('lists resets that give capacity back, soonest first, skipping small 5-hour refills', () => {
    const max = entry('claude', 'max');
    const pro = entry('codex', 'pro');
    const quotas = new Map<QuotaFileEntry, unknown>([
      [max, windows(weekly(91, 6), session(5, 2))],
      [pro, windows(weekly(20, 96, 'weekly'), session(40, 1))],
    ]);
    const glance = buildQuotaGlance([max, pro], (e) => quotas.get(e), NOW);

    expect(glance.upcoming.map((item) => [item.meter.id, item.gain])).toEqual([
      ['five-hour', 40],
      ['seven-day', 91],
      ['weekly', 20],
    ]);
  });

  test('merges accounts whose window resets at the same moment', () => {
    const a = entry('claude', 'a');
    const b = entry('claude', 'b');
    const quotas = new Map<QuotaFileEntry, unknown>([
      [a, windows(weekly(30, 24))],
      [b, windows(weekly(50, 24))],
    ]);
    const glance = buildQuotaGlance([a, b], (e) => quotas.get(e), NOW);

    expect(glance.upcoming).toHaveLength(1);
    expect(glance.upcoming[0].entries).toEqual([a, b]);
    expect(glance.upcoming[0].gain).toBe(80);
  });

  test('names providers that loaded without numbers, but not ones still loading', () => {
    const meta = entry('meta', 'meta');
    const xai = entry('xai', 'grok');
    const quotas = new Map<QuotaFileEntry, unknown>([
      [meta, { status: 'success' }],
      [xai, { status: 'loading' }],
    ]);
    const glance = buildQuotaGlance([meta, xai], (e) => quotas.get(e), NOW);

    expect(glance.silent.map((item) => item.provider)).toEqual(['meta']);
    expect(glance.pools).toEqual([]);
  });
});
