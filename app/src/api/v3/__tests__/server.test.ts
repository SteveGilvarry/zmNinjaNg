import { describe, it, expect, vi } from 'vitest';
import type { ApiClient } from '../../client';
import { getLatestServerStat, getStorageEventCount } from '../server';

function clientReturning(data: unknown) {
  const get = vi.fn().mockResolvedValue({ data });
  return { client: { backend: 'zmapi-v3', get } as unknown as ApiClient, get };
}

describe('getStorageEventCount', () => {
  it('reads the event total for one storage area from a single-row page', async () => {
    const { client, get } = clientReturning({ items: [], total: 1234, per_page: 1, current_page: 1, last_page: 1234 });

    await expect(getStorageEventCount(client, '3')).resolves.toBe(1234);

    const [url, config] = get.mock.calls[0];
    expect(url).toBe('/api/v3/events');
    expect(config.params).toMatchObject({ storage_id: '3', page_size: 1 });
  });
});

describe('getLatestServerStat', () => {
  // zm-api's /server-stats has no sort or filter, so the stat comes from the
  // live figures /system/status reports for the host zm-api runs on.
  it('builds the stat from /system/status', async () => {
    const { client, get } = clientReturning({
      running: true,
      stats: { cpu_load: 1.5, cpu_usage_percent: 30.8, total_swap: 2048, free_swap: 1024 },
    });

    const stat = await getLatestServerStat(client, '2026-06-09 09:00:00', '0');

    expect(get.mock.calls[0][0]).toBe('/api/v3/system/status');
    expect(stat).toMatchObject({ CpuLoad: 1.5, CpuUsagePercent: 30.8, TotalSwap: 2048, FreeSwap: 1024 });
  });

  it('answers undefined when the server reports no stats, so the page falls back to getLoad', async () => {
    const { client } = clientReturning({ running: true });

    await expect(getLatestServerStat(client, '2026-06-09 09:00:00', '0')).resolves.toBeUndefined();
  });
});
