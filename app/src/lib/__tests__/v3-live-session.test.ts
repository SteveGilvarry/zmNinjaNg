/**
 * The per-monitor live-session coordinator: one server start shared by every
 * tile showing a monitor, and a way to force a fresh start after a drop.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const startLive = vi.fn();
vi.mock('../../api/v3/live', () => ({
  startLive: (...args: unknown[]) => startLive(...args),
  stopLive: vi.fn(async () => undefined),
}));

import { acquireLiveSession, forgetLiveSessionStart, releaseLiveSession } from '../v3-live-session';
import { asProfileId } from '../../api/types';
import type { ApiClient } from '../../api/client';

const client = {} as ApiClient;
const profileId = asProfileId('p1');

describe('v3 live session coordinator', () => {
  beforeEach(() => {
    startLive.mockReset();
    startLive.mockResolvedValue({ monitor_id: 3, status: 'started', hls_playlist: null, webrtc_signaling: '/ws' });
  });

  it('starts the server session once for every tile showing the monitor', async () => {
    await Promise.all([
      acquireLiveSession(client, profileId, '3'),
      acquireLiveSession(client, profileId, '3'),
    ]);

    expect(startLive).toHaveBeenCalledTimes(1);
    releaseLiveSession(profileId, '3');
    releaseLiveSession(profileId, '3');
  });

  it('asks the server again after the start is forgotten, since the server may have dropped it', async () => {
    await acquireLiveSession(client, profileId, '4');

    forgetLiveSessionStart(profileId, '4');
    await acquireLiveSession(client, profileId, '4');

    expect(startLive).toHaveBeenCalledTimes(2);
    releaseLiveSession(profileId, '4');
    releaseLiveSession(profileId, '4');
  });
});
