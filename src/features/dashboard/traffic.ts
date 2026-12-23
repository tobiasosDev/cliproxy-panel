/** Requests of the last hours, summed over accounts and API keys. */

import type { AuthFileItem } from '@/types';
import type { ProviderRecentRequests } from '@/components/providers/hooks/useProviderRecentRequests';
import {
  mergeRecentRequestBucketGroups,
  normalizeRecentRequestUsageEntry,
  type RecentRequestBucket,
} from '@/utils/recentRequests';

/** 每个统计桶覆盖的分钟数（后端固定为 10 分钟 × 20 桶） */
export const BUCKET_MINUTES = 10;

export interface TrafficBucket {
  startMs: number;
  success: number;
  failed: number;
}

export interface Traffic {
  buckets: TrafficBucket[];
  total: number;
  failed: number;
  /** Highest number of requests in one bucket, for the bar heights. */
  peak: number;
}

/** `api-key-usage` 的键形如 `<baseUrl>|<apiKey>`，取第一个分隔符之后的部分 */
const apiKeyFromCompositeKey = (compositeKey: string): string => {
  const separatorIndex = compositeKey.indexOf('|');
  return separatorIndex < 0 ? '' : compositeKey.slice(separatorIndex + 1).trim();
};

/**
 * 流量数据有两个互不重叠的来源：`api-key-usage`（配置内联的 API Key 凭证）
 * 与 `auth-files`（文件/运行时凭证）。后端对二者的判定条件互斥，但插件提供的
 * 凭证理论上可同时命中，因此这里按 `account_type` + `account` 做一次防御性去重。
 */
export function buildTraffic(
  usageByProvider: ProviderRecentRequests,
  files: AuthFileItem[],
  nowMs: number
): Traffic {
  const groups: RecentRequestBucket[][] = [];
  const countedKeys = new Set<string>();

  usageByProvider.forEach((entries) =>
    entries.forEach((entry, compositeKey) => {
      const apiKey = apiKeyFromCompositeKey(compositeKey);
      if (apiKey) countedKeys.add(apiKey);
      if (entry.recentRequests.length > 0) groups.push(entry.recentRequests);
    })
  );
  files.forEach((file) => {
    const isApiKey =
      String(file.account_type ?? '')
        .trim()
        .toLowerCase() === 'api_key';
    // 已经由 api-key-usage 统计过的凭证不再重复计入
    if (isApiKey && countedKeys.has(String(file.account ?? '').trim())) return;
    const { recentRequests } = normalizeRecentRequestUsageEntry(file);
    if (recentRequests.length > 0) groups.push(recentRequests);
  });

  // The buckets end now; the newest one is still filling.
  const bucketMs = BUCKET_MINUTES * 60_000;
  const merged = mergeRecentRequestBucketGroups(groups);
  const endMs = (Math.floor(nowMs / bucketMs) + 1) * bucketMs;
  const buckets = merged.map(({ success, failed }, index) => ({
    startMs: endMs - (merged.length - index) * bucketMs,
    success,
    failed,
  }));
  const failed = buckets.reduce((sum, bucket) => sum + bucket.failed, 0);
  return {
    buckets,
    failed,
    total: failed + buckets.reduce((sum, bucket) => sum + bucket.success, 0),
    peak: Math.max(0, ...buckets.map((bucket) => bucket.success + bucket.failed)),
  };
}

/** Whole percent of requests that worked; never rounds a failure away. */
export function successPercent({ total, failed }: Pick<Traffic, 'total' | 'failed'>): number {
  if (total === 0) return 100;
  const percent = Math.round(((total - failed) / total) * 100);
  return failed > 0 ? Math.min(percent, 99) : percent;
}
