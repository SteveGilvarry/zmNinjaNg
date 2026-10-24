import { describe, it, expect, vi } from 'vitest';
import type { ApiClient } from '../../client';
import { asProfileId } from '../../types';
import { getMonitors } from '../monitors';

describe('getMonitors', () => {
  // The grid, montage and live-view stepping all read this list, so it has to
  // arrive in ZoneMinder's Sequence order on v3 too (refs #527).
  it('orders monitors by Sequence', async () => {
    const monitor = (id: number, sequence: number | null) => ({
      id, name: `Cam ${id}`, type: 'Ffmpeg', function: 'Modect', width: 1920, height: 1080, sequence, deleted: 0,
    });
    const get = vi.fn().mockImplementation((url: string) => Promise.resolve({
      data: url === '/api/v3/monitors'
        ? { items: [monitor(1, 3), monitor(2, null), monitor(3, 1)], total: 3, per_page: 500, current_page: 1, last_page: 1 }
        : { items: [] },
    }));
    const client = { backend: 'zmapi-v3', get } as unknown as ApiClient;

    const res = await getMonitors(client, asProfileId('p1'), { includeExcluded: true });

    expect(res.monitors.map((m) => String(m.Monitor.Id))).toEqual(['3', '1', '2']);
  });
});
