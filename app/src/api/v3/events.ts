/**
 * Events API - v3 (zm-api) implementation.
 *
 * Mirrors api/legacy/events.ts against the JSON /api/v3 endpoints, mapping
 * responses back to the app's EventData/EventsResponse shapes.
 */

import type { ApiClient } from '../client';
import type { EventsResponse, EventData, ProfileId } from '../types';
import type { ConsoleEventCount, EventFilters } from '../legacy/events';
import {
  PaginatedEventsResponseSchema,
  EventResponseSchema,
  EventCountsByMonitorResponseSchema,
} from './types';
import { mapEventData } from './mappers';
import { log, LogLevel } from '../../lib/logger';
import { getExcludedMonitorIds } from '../../lib/profile/profile-settings';
import { API_PAGINATION } from '../../lib/zmninja-ng-constants';
import { V3_FILTER_PREVIEW_PATH } from '../../lib/zm/zm-constants';
import { buildEventRules, monitorIdsOf, monitorRules, textRules, toV3Timestamp, type FilterRule } from './event-query';

export { toV3Timestamp };

const SORT_MAP: Record<string, string> = {
  StartDateTime: 'start_time',
  EndDateTime: 'end_time',
  MaxScore: 'max_score',
  AvgScore: 'avg_score',
  TotScore: 'tot_score',
  AlarmFrames: 'alarm_frames',
  Length: 'length',
  Id: 'id',
};

/** Sort and direction as GET /events takes them. */
function listSortParams(filters: EventFilters): Record<string, string> {
  const params: Record<string, string> = {};
  if (filters.sort) params.sort = SORT_MAP[filters.sort] ?? 'start_time';
  if (filters.direction) params.direction = filters.direction;
  return params;
}

/** POST /filters/preview: one page of the events matching `rules`. */
async function previewEvents(
  client: ApiClient,
  rules: FilterRule[],
  sort: { field: string; dir: 'asc' | 'desc' } | undefined,
  pageSize: number,
  intent: string,
) {
  const response = await client.post(
    V3_FILTER_PREVIEW_PATH,
    { where: { match: 'all', rules }, ...(sort ? { sort } : {}) },
    { params: { page: 1, page_size: pageSize }, intent },
  );
  return PaginatedEventsResponseSchema.parse(response.data);
}

function eventsResponse(events: EventData[], limit: number, page: { total: number; last_page: number; current_page: number }): EventsResponse {
  return {
    events,
    pagination: {
      page: 1,
      pageCount: page.last_page,
      current: page.current_page,
      count: events.length,
      prevPage: page.current_page > 1,
      nextPage: page.current_page < page.last_page,
      limit,
      totalCount: page.total,
    },
  };
}

/**
 * Events carrying any of `tagIds`. The filter preview has no tag field, so
 * this is the one query that goes through GET /events, which takes a tag list
 * but only one monitor, an inclusive start and substring text matches. What it
 * can't take is filtered over the returned page, which can then come up short.
 */
async function getEventsByTag(
  client: ApiClient,
  filters: EventFilters,
  tagIds: string[],
  excluded: Set<string>,
  limit: number,
): Promise<EventsResponse> {
  const monitorIds = monitorIdsOf(filters);
  const params: Record<string, string | number> = { page: 1, page_size: limit, tag_id: tagIds.join(','), ...listSortParams(filters) };
  if (monitorIds.length === 1) params.monitor_id = monitorIds[0];
  if (filters.startDateTime) params.start_time = toV3Timestamp(filters.startDateTime);
  if (filters.minAlarmFrames) params.alarm_frames_min = filters.minAlarmFrames;
  if (filters.archived) params.archived = 'true';

  const response = await client.get('/api/v3/events', { params, intent: 'Fetch tagged events' });
  const page = PaginatedEventsResponseSchema.parse(response.data);

  const allow = monitorIds.length > 1 ? new Set(monitorIds) : null;
  const before = (value: string, bound: string | undefined) =>
    !bound || Date.parse(toV3Timestamp(value)) <= Date.parse(toV3Timestamp(bound));
  // Every text pattern runs here: GET's substring match can't take `.*`.
  const text = [
    filters.cause && { regex: filters.cause, field: 'Cause' as const, negate: false },
    filters.causeExclude && { regex: filters.causeExclude, field: 'Cause' as const, negate: true },
    filters.notesRegexp && { regex: filters.notesRegexp, field: 'Notes' as const, negate: false },
  ].flatMap((t) => (t ? [{ ...t, re: new RegExp(t.regex, 'i') }] : []));

  const events = page.items.map(mapEventData).filter((e) => {
    if (excluded.has(e.Event.MonitorId) || (allow && !allow.has(e.Event.MonitorId))) return false;
    if (!before(e.Event.StartDateTime, filters.startDateTimeMax)) return false;
    if (filters.endDateTime && e.Event.EndDateTime && !before(e.Event.EndDateTime, filters.endDateTime)) return false;
    return text.every(({ re, field, negate }) => {
      const value = e.Event[field];
      return value != null && re.test(value) !== negate;
    });
  });
  return eventsResponse(events, limit, page);
}

export async function getEvents(
  client: ApiClient,
  profileId: ProfileId,
  filters: EventFilters = {},
): Promise<EventsResponse> {
  const limit = filters.limit || API_PAGINATION.eventsPerPage;
  const nothing = () => eventsResponse([], limit, { total: 0, last_page: 0, current_page: 1 });
  const excludedIds = getExcludedMonitorIds(profileId);
  const excluded = new Set(excludedIds);

  // An empty id or tag list is a filter that matches nothing, not "no
  // filter" (see EventFilters). As in legacy, eventIds wins over tagIds.
  if (filters.eventIds != null && filters.eventIds.length === 0) return nothing();
  if (filters.eventIds == null && filters.tagIds != null) {
    return filters.tagIds.length === 0 ? nothing() : getEventsByTag(client, filters, filters.tagIds, excluded, limit);
  }

  const { rules, residual } = buildEventRules(filters, excludedIds);
  let page;
  if (rules.length === 0) {
    const response = await client.get('/api/v3/events', {
      params: { page: 1, page_size: limit, ...listSortParams(filters) },
      intent: 'Fetch events list',
    });
    page = PaginatedEventsResponseSchema.parse(response.data);
  } else {
    const sort = filters.sort || filters.direction
      ? { field: SORT_MAP[filters.sort ?? ''] ?? 'start_time', dir: filters.direction ?? 'desc' }
      : undefined;
    page = await previewEvents(client, rules, sort, limit, 'Fetch filtered events');
  }

  const events = page.items
    .map(mapEventData)
    .filter((e) => !excluded.has(e.Event.MonitorId) && residual.every((test) => test(e)))
    .slice(0, limit);
  return eventsResponse(events, limit, page);
}

/**
 * The nearest event before or after `currentStartDateTime` that passes the
 * list's monitor, alarm-frame and notes filters: the same three legacy keeps.
 */
export async function getAdjacentEvent(
  client: ApiClient,
  profileId: ProfileId,
  direction: 'next' | 'prev',
  currentStartDateTime: string,
  filters: EventFilters = {},
): Promise<EventData | null> {
  const excludedIds = getExcludedMonitorIds(profileId);
  const text = textRules({ notesRegexp: filters.notesRegexp });
  const rules: FilterRule[] = [
    ...monitorRules(filters, excludedIds),
    ...(filters.minAlarmFrames ? [{ field: 'alarm_frames', op: 'gte', value: filters.minAlarmFrames }] : []),
    ...text.rules,
    { field: 'start_time', op: direction === 'next' ? 'gt' : 'lt', value: toV3Timestamp(currentStartDateTime) },
  ];

  try {
    const page = await previewEvents(
      client,
      rules,
      { field: 'start_time', dir: direction === 'next' ? 'asc' : 'desc' },
      text.residual.length > 0 ? API_PAGINATION.eventsPerPage : 1,
      `Fetch ${direction} event`,
    );
    return page.items.map(mapEventData).find((e) => text.residual.every((test) => test(e))) ?? null;
  } catch (err) {
    log.api('Failed to fetch adjacent event (v3)', LogLevel.ERROR, { direction, error: err });
    return null;
  }
}

export async function getEvent(client: ApiClient, eventId: string): Promise<EventData> {
  const response = await client.get(`/api/v3/events/${eventId}`, {
    intent: `Fetch event ${eventId}`,
  });
  return mapEventData(EventResponseSchema.parse(response.data));
}

export async function deleteEvent(client: ApiClient, eventId: string): Promise<void> {
  await client.delete(`/api/v3/events/${eventId}`);
}

export async function setEventArchived(client: ApiClient, eventId: string, archived: boolean): Promise<void> {
  await client.patch(`/api/v3/events/${eventId}`, { archived });
}

/** Parse a ZM-style interval string ('1 hour', '6 hours', '1 day', '1 week') into hours. */
function intervalToHours(interval: string): number {
  const m = interval.trim().match(/^(\d+)\s*(hour|day|week|min|minute)/i);
  if (!m) return 1;
  const n = parseInt(m[1], 10);
  const unit = m[2].toLowerCase();
  if (unit.startsWith('day')) return n * 24;
  if (unit.startsWith('week')) return n * 168;
  if (unit.startsWith('min')) return Math.max(1, Math.round(n / 60));
  return n; // hours
}

export async function getConsoleEvents(
  client: ApiClient,
  profileId: ProfileId,
  interval: string,
): Promise<ConsoleEventCount[]> {
  const hours = intervalToHours(interval);
  const response = await client.get(`/api/v3/events/counts-by-monitor/${hours}`, {
    intent: `Fetch event counts (${hours}h)`,
  });
  const parsed = EventCountsByMonitorResponseSchema.parse(response.data);

  const excluded = new Set(getExcludedMonitorIds(profileId));
  return parsed.counts
    .filter(({ monitor_id }) => !excluded.has(String(monitor_id)))
    .map(({ monitor_id, count }) => ({ monitorId: String(monitor_id), count }));
}

/**
 * How many events a monitor has recorded since a watermark, and the newest
 * one's timestamp. Backs the new-event badge on monitor tiles.
 *
 * Only the count and the newest timestamp are needed, so this asks for a single
 * event sorted newest-first and reads the total off the pagination envelope.
 *
 * "Since" is strict. GET /events treats start_time as inclusive, which counts
 * the watermark's own event again and leaves a "1 new" badge that never
 * clears, so a watermarked count goes through the filter preview's `gt`.
 */
export async function getMonitorEventsSince(
  client: ApiClient,
  monitorId: string,
  since: string | null,
): Promise<{ count: number; newest: string | null }> {
  const intent = `Count events for monitor ${monitorId} since ${since ?? 'the beginning'}`;
  let page;
  if (since === null) {
    // First poll for the monitor: ask for its newest event outright.
    const response = await client.get('/api/v3/events', {
      params: { monitor_id: monitorId, page: 1, page_size: 1, sort: 'start_time', direction: 'desc' },
      intent,
    });
    page = PaginatedEventsResponseSchema.parse(response.data);
  } else {
    page = await previewEvents(
      client,
      [
        { field: 'monitor_id', op: 'eq', value: Number(monitorId) },
        { field: 'start_time', op: 'gt', value: toV3Timestamp(since) },
      ],
      { field: 'start_time', dir: 'desc' },
      1,
      intent,
    );
  }

  const newest = page.items[0] ? mapEventData(page.items[0]).Event.StartDateTime : null;
  log.api('Counted new events for monitor (v3)', LogLevel.DEBUG, { monitorId, since, count: page.total });
  return { count: page.total, newest };
}
