import { describe, expect, test } from 'bun:test';
import { readRecentFailures } from '@/features/dashboard/recentFailures';
import { buildTraffic, successPercent } from '@/features/dashboard/traffic';
import { migrateStoredTheme } from '@/stores/useThemeStore';

// Line formats of CLIProxyAPI v8: gin_logger.go and conductor_execution.go.
const attempt = (time: string, id: string, status: number, file: string, provider = 'codex') =>
  `[2026-12-22 ${time}] [${id}] [warn ] [conductor_execution.go:2039] ${status} |         812ms | ` +
  `upstream execution failed: provider=${provider} model=gpt-5.6 auth=provider=${provider} auth_file=${file} err=limit`;
const access = (time: string, id: string, status: number, path = '/v1/responses') =>
  `[2026-12-22 ${time}] [${id}] [info ] [gin_logger.go:113] ${status} |       23.559s |       127.0.0.1 | POST    "${path}?beta=true"`;

describe('recent failures', () => {
  /** The server runs in UTC+1. */
  const utc = (hours: number, minutes: number, seconds = 0) =>
    Date.UTC(2026, 11, 22, hours - 1, minutes, seconds);
  const read = (lines: string[], limit = 5) => {
    const newest = lines
      .map((line) => line.slice(12, 20))
      .sort()
      .at(-1)!;
    const [hours, minutes, seconds] = newest.split(':').map(Number);
    return readRecentFailures(lines, limit, utc(hours, minutes, seconds) / 1000);
  };

  test('tells a failed attempt from a failed request, newest first', () => {
    const failures = read([
      access('13:31:12', 'aaaaaaaa', 502, '/v1/messages'),
      attempt('14:30:29', 'bbbbbbbb', 429, 'codex-lab.json'),
      access('14:30:31', 'bbbbbbbb', 200),
      access('14:31:02', 'cccccccc', 200),
    ]);
    expect(failures).toEqual([
      {
        id: 'bbbbbbbb',
        atMs: utc(14, 30, 31),
        kind: 'attempt',
        status: 429,
        provider: 'codex',
        authFile: 'codex-lab.json',
        path: '/v1/responses',
      },
      {
        id: 'aaaaaaaa',
        atMs: utc(13, 31, 12),
        kind: 'request',
        status: 502,
        provider: null,
        authFile: null,
        path: '/v1/messages',
      },
    ]);
  });

  test('blames an account only for the status it caused', () => {
    const [same] = read([
      attempt('14:00:00', 'aaaaaaaa', 500, 'one.json'),
      attempt('14:00:01', 'aaaaaaaa', 503, 'two.json'),
      access('14:00:02', 'aaaaaaaa', 503),
    ]);
    expect(same).toMatchObject({ kind: 'request', status: 503, authFile: 'two.json' });
    // The proxy moved on to an account that rejected the request itself.
    const [other] = read([
      attempt('14:00:00', 'aaaaaaaa', 429, 'one.json'),
      access('14:00:02', 'aaaaaaaa', 400),
    ]);
    expect(other).toMatchObject({ kind: 'request', status: 400, authFile: null, provider: null });
  });

  test('reads file names with spaces', () => {
    const lines = ['work', 'home'].flatMap((name, index) => {
      const id = name[0].replace('w', 'a').replace('h', 'b').repeat(8);
      return [
        attempt(`14:0${index}:00`, id, 429, `codex ${name}.json`),
        access(`14:0${index}:01`, id, 200),
      ];
    });
    expect(read(lines).map((failure) => failure.authFile)).toEqual([
      'codex home.json',
      'codex work.json',
    ]);
  });

  test('lists the same failure of an account once and respects the limit', () => {
    const lines = ['a', 'b', 'c'].flatMap((letter, index) => {
      const id = letter.repeat(8);
      return [attempt(`14:0${index}:00`, id, 401, 'ci.json'), access(`14:0${index}:01`, id, 200)];
    });
    expect(read(lines).map((failure) => failure.id)).toEqual(['cccccccc']);
    lines.push(access('14:09:00', 'dddddddd', 500));
    expect(read(lines, 1).map((failure) => failure.id)).toEqual(['dddddddd']);
  });

  test('skips running retries, cancelled requests and lines without a request id', () => {
    expect(
      read([
        attempt('14:00:00', 'aaaaaaaa', 429, 'one.json'),
        access('14:00:02', 'bbbbbbbb', 499),
        access('14:00:03', '--------', 401, '/v8/management/config'),
        '[2026-12-22 14:00:04] [--------] [info ] [watcher.go:1] config file changed',
      ])
    ).toEqual([]);
  });
});

describe('dashboard traffic', () => {
  const now = Date.UTC(2026, 11, 22, 14, 34);

  test('adds accounts and API keys and dates the buckets', () => {
    const traffic = buildTraffic(
      new Map([
        [
          'codex',
          new Map([
            ['|key', { success: 5, failed: 0, recentRequests: [{ success: 5, failed: 0 }] }],
          ]),
        ],
      ]),
      [
        {
          name: 'a',
          recent_requests: [
            { success: 10, failed: 2 },
            { success: 3, failed: 0 },
          ],
        },
        // The same key again, reported by a plugin: counted once.
        {
          name: 'b',
          account_type: 'api_key',
          account: 'key',
          recent_requests: [{ success: 5, failed: 0 }],
        },
      ],
      now
    );
    expect(traffic.buckets).toEqual([
      { startMs: Date.UTC(2026, 11, 22, 14, 20), success: 10, failed: 2 },
      { startMs: Date.UTC(2026, 11, 22, 14, 30), success: 8, failed: 0 },
    ]);
    expect(traffic).toMatchObject({ total: 20, failed: 2, peak: 12 });
  });

  test('is empty without data', () => {
    expect(buildTraffic(new Map(), [], now)).toEqual({ buckets: [], total: 0, failed: 0, peak: 0 });
  });

  test('never rounds a failure away', () => {
    expect(successPercent({ total: 4000, failed: 85 })).toBe(98);
    expect(successPercent({ total: 4000, failed: 1 })).toBe(99);
    expect(successPercent({ total: 4000, failed: 0 })).toBe(100);
  });
});

describe('stored theme', () => {
  test('maps the removed second light theme to light', () => {
    expect(migrateStoredTheme('white')).toBe('light');
    expect(migrateStoredTheme('dark')).toBe('dark');
    expect(migrateStoredTheme('sepia')).toBeNull();
  });
});
