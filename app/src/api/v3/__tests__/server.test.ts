import { describe, it, expect, vi } from 'vitest';
import type { ApiClient } from '../../client';
import { getDaemonCheck, getLatestServerStat, getStorageEventCount, getStorages } from '../server';
import { getServerTimeZone } from '../time';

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

describe('getStorages', () => {
  // zm-api reports usage under `filesystem`; the Server page's usage bar reads
  // DiskTotalSpace and DiskUsedSpace and stayed hidden without them.
  it('reads total and used bytes from the filesystem block', async () => {
    const { client } = clientReturning({
      items: [{
        id: 1, name: 'Default', path: '/var/cache/zoneminder/events', type: 'local', disk_space: 46589208947,
        filesystem: { total_bytes: 253052891136, used_bytes: 181696606208, available_bytes: 59743469568, usage_percent: 75.2 },
      }],
      total: 1, per_page: 100, current_page: 1, last_page: 1,
    });

    const [storage] = await getStorages(client);

    expect(storage).toMatchObject({ DiskTotalSpace: 253052891136, DiskUsedSpace: 181696606208, DiskSpace: 46589208947 });
  });

  it('leaves usage empty for a storage area whose filesystem could not be read', async () => {
    const { client } = clientReturning({
      items: [{ id: 2, name: 'Offline', filesystem: null }], total: 1, per_page: 100, current_page: 1, last_page: 1,
    });

    const [storage] = await getStorages(client);

    expect(storage).toMatchObject({ DiskTotalSpace: null, DiskUsedSpace: null });
  });
});

describe('getDaemonCheck', () => {
  // The health check only proves zm-api answers. Whether ZoneMinder itself is
  // running is `running` on /system/status.
  it('reports ZoneMinder stopped when zm-api answers but says it is not running', async () => {
    const { client, get } = clientReturning({ running: false });

    await expect(getDaemonCheck(client)).resolves.toBe(false);
    expect(get.mock.calls[0][0]).toBe('/api/v3/system/status');
  });

  it('reports ZoneMinder running when the status says so', async () => {
    const { client } = clientReturning({ running: true });

    await expect(getDaemonCheck(client)).resolves.toBe(true);
  });

  it('reports stopped when the status cannot be read', async () => {
    const get = vi.fn().mockRejectedValue(new Error('down'));

    await expect(getDaemonCheck({ backend: 'zmapi-v3', get } as unknown as ApiClient)).resolves.toBe(false);
  });
});

describe('getServerTimeZone', () => {
  it("reads the server's timezone from /system/locale", async () => {
    const { client, get } = clientReturning({ timezone: 'Australia/Melbourne', utc_offset: '+11:00' });

    await expect(getServerTimeZone(client)).resolves.toBe('Australia/Melbourne');
    expect(get.mock.calls[0][0]).toBe('/api/v3/system/locale');
  });

  it('fails when the server does not answer, so the caller keeps the timezone it has', async () => {
    const get = vi.fn().mockRejectedValue(new Error('down'));

    await expect(getServerTimeZone({ backend: 'zmapi-v3', get } as unknown as ApiClient)).rejects.toThrow('down');
  });
});
