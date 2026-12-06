import { describe, it, expect, vi } from 'vitest';
import type { ApiClient } from '../../client';
import { asProfileId } from '../../types';
import { getMonitors, getAlarmStatus } from '../monitors';
import { parseAlarmState } from '../../../lib/monitor/alarm-state';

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

describe('getAlarmStatus', () => {
  // The alarm endpoint answers with the monitor row, which carries no alarm
  // state, so the toggle, the tile border and Live Activity all read
  // "unknown". The live state is on GET /monitor-status/{id}.
  function clientWith(status: Record<string, unknown>) {
    const get = vi.fn().mockResolvedValue({ data: { monitor_id: 1, status: 'Connected', ...status } });
    const patch = vi.fn().mockResolvedValue({ data: { id: 1, name: 'Door' } });
    return { client: { backend: 'zmapi-v3', get, patch } as unknown as ApiClient, get, patch };
  }

  it.each([
    ['idle', 'idle'],
    ['prealarm', 'prealarm'],
    ['alarm', 'alarm'],
    ['alert', 'alert'],
  ])('reads %s from the monitor status', async (alarmState, expected) => {
    const { client, get, patch } = clientWith({ alarm_state: alarmState });

    expect(parseAlarmState(await getAlarmStatus(client, '1'))).toBe(expected);
    expect(get.mock.calls[0][0]).toBe('/api/v3/monitor-status/1');
    expect(patch.mock.calls).toEqual([]);
  });

  it('reads unknown while the capture process is down and reports no state', async () => {
    const { client } = clientWith({ alarm_state: null });

    expect(parseAlarmState(await getAlarmStatus(client, '1'))).toBe('unknown');
  });
});
