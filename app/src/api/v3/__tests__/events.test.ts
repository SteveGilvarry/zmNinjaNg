import { describe, it, expect, vi } from 'vitest';
import type { ApiClient } from '../../client';
import { toV3Timestamp, getMonitorEventsSince, getEvents, getAdjacentEvent } from '../events';
import { regexToLikePatterns } from '../event-query';
import { asProfileId } from '../../types';

describe('toV3Timestamp', () => {
  it('converts a naive local datetime to a full RFC3339 instant', () => {
    const out = toV3Timestamp('2026-06-08 19:27:31');
    // Must carry a timezone so the v3 server can deserialize it.
    expect(out).toMatch(/[zZ]$|[+-]\d{2}:\d{2}$/);
    // Same instant as the local wall-clock the user picked.
    expect(new Date(out).getTime()).toBe(new Date('2026-06-08T19:27:31').getTime());
  });

  it('accepts a space- or T-separated input', () => {
    expect(toV3Timestamp('2026-06-08 19:27:31')).toBe(toV3Timestamp('2026-06-08T19:27:31'));
  });

  it('passes through a value that already has a Z zone', () => {
    expect(toV3Timestamp('2026-06-08T19:27:31Z')).toBe('2026-06-08T19:27:31Z');
  });

  it('passes through a value that already has an offset zone', () => {
    expect(toV3Timestamp('2026-06-08T19:27:31+10:00')).toBe('2026-06-08T19:27:31+10:00');
  });

  it('leaves an unparseable string unchanged rather than emitting Invalid Date', () => {
    expect(toV3Timestamp('not-a-date')).toBe('not-a-date');
  });
});

const PREVIEW = '/api/v3/filters/preview';
const page = (items: unknown[], total = items.length) => ({
  items, total, per_page: 100, current_page: 1, last_page: 1,
});
const ev = (id: number, start: string, cause: string, notes = '') => ({
  id, monitor_id: 1, name: `Event-${id}`, width: 1920, height: 1080, start_date_time: start, cause, notes,
});

/** A v3 client whose list (GET) and filter preview (POST) both answer `data`. */
function clientReturning(data: unknown) {
  const get = vi.fn().mockResolvedValue({ data });
  const post = vi.fn().mockResolvedValue({ data });
  return { client: { backend: 'zmapi-v3', get, post } as unknown as ApiClient, get, post };
}
/** The rules of the one filter preview the client was asked for. */
const rulesOf = (post: ReturnType<typeof vi.fn>) => {
  expect(post.mock.calls).toHaveLength(1);
  expect(post.mock.calls[0][0]).toBe(PREVIEW);
  return post.mock.calls[0][1].where.rules;
};

describe('regexToLikePatterns', () => {
  it.each([
    ['detected:', ['%detected:%']],
    ['detected:.*person', ['%detected:%person%']],
    ['detected:.*(car|truck)', ['%detected:%car%', '%detected:%truck%']],
    ['50%_off', ['%50\\%\\_off%']],
  ])('turns %s into LIKE patterns', (regex, expected) => {
    expect(regexToLikePatterns(regex)).toEqual(expected);
  });

  it.each(['^Motion$', 'a+b', '[abc]', 'a(b', 'x(a.|b)'])('gives up on %s, which LIKE cannot express', (regex) => {
    expect(regexToLikePatterns(regex)).toBeNull();
  });
});

describe('getMonitorEventsSince', () => {
  /**
   * Backs the new-event badge on monitor tiles. zm-api's GET /events treats
   * start_time as inclusive, so asking it "since the newest event I saw"
   * counts that event again and the badge never clears. The filter preview
   * takes a strict "after".
   */
  it('counts only events that started after the watermark', async () => {
    const { client, post } = clientReturning(page([ev(9, '2026-06-09T10:00:00Z', 'Motion')], 4));

    await expect(getMonitorEventsSince(client, '7', '2026-06-09T09:00:00Z')).resolves.toEqual({
      count: 4,
      newest: '2026-06-09T10:00:00Z',
    });

    expect(rulesOf(post)).toEqual([
      { field: 'monitor_id', op: 'eq', value: 7 },
      { field: 'start_time', op: 'gt', value: '2026-06-09T09:00:00Z' },
    ]);
    expect(post.mock.calls[0][1].sort).toEqual({ field: 'start_time', dir: 'desc' });
    expect(post.mock.calls[0][2].params).toMatchObject({ page: 1, page_size: 1 });
  });

  it('sends the watermark with a zone, which the server requires', async () => {
    const { client, post } = clientReturning(page([]));

    await getMonitorEventsSince(client, '7', '2026-06-09 09:00:00');

    expect(String(rulesOf(post)[1].value)).toMatch(/[zZ]$|[+-]\d{2}:\d{2}$/);
  });

  it('asks for the newest event outright on the first poll, when there is no watermark', async () => {
    const { client, get, post } = clientReturning(page([]));

    await expect(getMonitorEventsSince(client, '7', null)).resolves.toEqual({ count: 0, newest: null });

    expect(post.mock.calls).toEqual([]);
    expect(get.mock.calls[0][1].params).toMatchObject({ monitor_id: '7', page_size: 1, direction: 'desc' });
  });
});

describe('getEvents', () => {
  const p1 = asProfileId('p1');

  it('lists events without a filter preview when nothing is filtered', async () => {
    const { client, get, post } = clientReturning(page([ev(1, '2026-06-09T09:00:00Z', 'Motion')]));

    const res = await getEvents(client, p1, { limit: 50, sort: 'StartDateTime', direction: 'desc' });

    expect(post.mock.calls).toEqual([]);
    expect(get.mock.calls[0][0]).toBe('/api/v3/events');
    expect(get.mock.calls[0][1].params).toMatchObject({ page_size: 50, sort: 'start_time', direction: 'desc' });
    expect(res.events.map((e) => String(e.Event.Id))).toEqual(['1']);
  });

  it('has the server apply every filter it can, so pages and totals are of the filtered set', async () => {
    const { client, post } = clientReturning(page([], 0));

    await getEvents(client, p1, {
      monitorId: '1, 2',
      startDateTime: '2026-06-09T00:00:00Z',
      startDateTimeMax: '2026-06-09T12:00:00Z',
      endDateTime: '2026-06-10T00:00:00Z',
      minAlarmFrames: 3,
      archived: true,
      cause: 'Linked',
      causeExclude: 'Continuous',
      notesRegexp: 'detected:.*(car|truck)',
      sort: 'MaxScore',
      direction: 'asc',
      limit: 25,
    });

    expect(rulesOf(post)).toEqual([
      { field: 'monitor_id', op: 'in', value: [1, 2] },
      { field: 'start_time', op: 'gte', value: '2026-06-09T00:00:00Z' },
      { field: 'start_time', op: 'lte', value: '2026-06-09T12:00:00Z' },
      { field: 'end_time', op: 'lte', value: '2026-06-10T00:00:00Z' },
      { field: 'alarm_frames', op: 'gte', value: 3 },
      { field: 'archived', op: 'eq', value: 1 },
      { field: 'cause', op: 'like', value: '%Linked%' },
      { field: 'cause', op: 'not_like', value: '%Continuous%' },
      { match: 'any', rules: [
        { field: 'notes', op: 'like', value: '%detected:%car%' },
        { field: 'notes', op: 'like', value: '%detected:%truck%' },
      ] },
    ]);
    expect(post.mock.calls[0][1].sort).toEqual({ field: 'max_score', dir: 'asc' });
    expect(post.mock.calls[0][2].params).toEqual({ page: 1, page_size: 25 });
  });

  it('asks for the favourites by id', async () => {
    const { client, post } = clientReturning(page([ev(9, '2026-06-09T09:00:00Z', 'Motion')]));

    const res = await getEvents(client, p1, { eventIds: ['5', '9'] });

    expect(rulesOf(post)).toEqual([{ field: 'id', op: 'in', value: [5, 9] }]);
    expect(res.pagination.totalCount).toBe(1);
  });

  it.each([
    ['eventIds', { eventIds: [] }],
    ['tagIds', { tagIds: [] }],
  ])('answers no events, with no request, for an empty %s list', async (_name, filters) => {
    const { client, get, post } = clientReturning(page([ev(1, '2026-06-09T09:00:00Z', 'Motion')]));

    const res = await getEvents(client, p1, filters);

    expect(res.events).toEqual([]);
    expect(res.pagination.totalCount).toBe(0);
    expect([...get.mock.calls, ...post.mock.calls]).toEqual([]);
  });

  it('asks the events list for any of the selected tags, which the filter preview cannot', async () => {
    const { client, get, post } = clientReturning(page([]));

    await getEvents(client, p1, { tagIds: ['3', '8'], monitorId: '2', minAlarmFrames: 1 });

    expect(post.mock.calls).toEqual([]);
    expect(get.mock.calls[0][1].params).toMatchObject({ tag_id: '3,8', monitor_id: '2', alarm_frames_min: 1 });
  });

  it('applies a pattern LIKE cannot express to the page the server returned', async () => {
    const { client, post } = clientReturning(page([
      ev(1, '2026-06-09T09:00:00Z', 'Motion'),
      ev(2, '2026-06-09T10:00:00Z', 'Motion:All'),
    ]));

    const res = await getEvents(client, p1, { cause: '^Motion$', minAlarmFrames: 1 });

    expect(rulesOf(post)).toEqual([{ field: 'alarm_frames', op: 'gte', value: 1 }]);
    expect(res.events.map((e) => String(e.Event.Id))).toEqual(['1']);
  });
});

describe('getAdjacentEvent', () => {
  // Previous/next on Event Detail must stay inside the list's filters, as
  // legacy does: the monitor, the alarm-frame floor and the notes pattern.
  it('asks for the first event strictly after this one that passes the filters', async () => {
    const { client, post } = clientReturning(page([ev(11, '2026-06-09T10:05:00Z', 'Motion')]));

    const next = await getAdjacentEvent(client, asProfileId('p1'), 'next', '2026-06-09T10:00:00Z', {
      monitorId: '4', minAlarmFrames: 2, notesRegexp: 'detected:',
    });

    expect(rulesOf(post)).toEqual([
      { field: 'monitor_id', op: 'eq', value: 4 },
      { field: 'alarm_frames', op: 'gte', value: 2 },
      { field: 'notes', op: 'like', value: '%detected:%' },
      { field: 'start_time', op: 'gt', value: '2026-06-09T10:00:00Z' },
    ]);
    expect(post.mock.calls[0][1].sort).toEqual({ field: 'start_time', dir: 'asc' });
    expect(String(next?.Event.Id)).toBe('11');
  });

  it('asks for the nearest earlier event, newest first, for previous', async () => {
    const { client, post } = clientReturning(page([]));

    await expect(getAdjacentEvent(client, asProfileId('p1'), 'prev', '2026-06-09T10:00:00Z')).resolves.toBeNull();

    expect(rulesOf(post)).toEqual([{ field: 'start_time', op: 'lt', value: '2026-06-09T10:00:00Z' }]);
    expect(post.mock.calls[0][1].sort).toEqual({ field: 'start_time', dir: 'desc' });
  });
});
