/**
 * Timeline alarm markers ask for the alarm frames of a run of event ids.
 * CakePHP answers that in one request. zm-api's /frames lists one event's
 * frames at a time with no score filter, so a v3 client must not be sent the
 * CakePHP path (it 404s once per bucket) and reports no markers instead.
 */
import { describe, it, expect, vi } from 'vitest';
import type { ApiClient } from '../client';
import { getAlarmFrames } from '../frames';

function clientFor(backend: 'legacy' | 'zmapi-v3') {
  const get = vi.fn().mockResolvedValue({
    data: { frames: [{ Frame: { EventId: '10', Delta: '1.5', Score: '40' } }] },
  });
  return { client: { backend, get } as unknown as ApiClient, get };
}

describe('getAlarmFrames', () => {
  it('reads the frames index on a legacy server', async () => {
    const { client, get } = clientFor('legacy');

    await expect(getAlarmFrames(client, '0', '49')).resolves.toEqual([{ eventId: '10', delta: 1.5, score: 40 }]);
    expect(decodeURIComponent(get.mock.calls[0][0])).toBe('/frames/index/EventId >=:0/EventId <=:49/Score >:0.json');
  });

  it('reports no alarm frames on zm-api without requesting the CakePHP path', async () => {
    const { client, get } = clientFor('zmapi-v3');

    await expect(getAlarmFrames(client, '0', '49')).resolves.toEqual([]);
    expect(get.mock.calls).toEqual([]);
  });
});
