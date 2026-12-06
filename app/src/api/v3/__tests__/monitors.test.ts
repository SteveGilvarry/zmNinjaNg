import { describe, it, expect, vi } from 'vitest';
import type { ApiClient } from '../../client';
import { asProfileId } from '../../types';
import { getMonitors, getAlarmStatus, updateMonitor } from '../monitors';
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

describe('updateMonitor', () => {
  // The monitor settings dialog saves ZoneMinder's Monitor[Field] form keys.
  // Only six were translated; the rest were dropped, the PATCH went out
  // without them, and the dialog reported the save as done.
  function patching() {
    const patch = vi.fn().mockResolvedValue({ data: {} });
    return { client: { backend: 'zmapi-v3', patch } as unknown as ApiClient, patch };
  }

  it("sends every field the settings dialog edits, in zm-api's names and types", async () => {
    const { client, patch } = patching();

    await updateMonitor(client, '3', {
      'Monitor[SaveJPEGs]': '3',
      'Monitor[VideoWriter]': '2',
      'Monitor[Path]': 'rtsp://cam.test/stream',
      'Monitor[User]': 'viewer',
      'Monitor[Pass]': 'secret',
      'Monitor[Method]': 'rtpRtsp',
      'Monitor[MaxFPS]': '12.5',
      'Monitor[AlarmMaxFPS]': '',
      'Monitor[Orientation]': 'ROTATE_90',
      'Monitor[EventStartCommand]': '/usr/bin/start',
      'Monitor[EventEndCommand]': '',
      'Monitor[Capturing]': 'Always',
    });

    expect(patch.mock.calls[0][0]).toBe('/api/v3/monitors/3');
    expect(patch.mock.calls[0][1]).toEqual({
      save_jpe_gs: 3,
      video_writer: 2,
      path: 'rtsp://cam.test/stream',
      user: 'viewer',
      pass: 'secret',
      method: 'rtpRtsp',
      max_fps: 12.5,
      // An emptied FPS box means "no limit", which ZoneMinder stores as 0.
      alarm_max_fps: 0,
      orientation: 'ROTATE_90',
      event_start_command: '/usr/bin/start',
      event_end_command: '',
      capturing: 'Always',
    });
  });

  it('refuses a field it cannot translate instead of reporting a save that dropped it', async () => {
    const { client, patch } = patching();

    await expect(updateMonitor(client, '3', { 'Monitor[Palette]': '1' })).rejects.toThrow(/Palette/);
    expect(patch.mock.calls).toEqual([]);
  });
});
