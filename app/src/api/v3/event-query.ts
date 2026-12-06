/**
 * Turns the app's EventFilters into zm-api's structured filter, the body of
 * POST /api/v3/filters/preview.
 *
 * GET /api/v3/events takes one monitor, an inclusive start time and substring
 * matches, which left favourites, monitor lists, "started before" and cause
 * exclusion to be filtered over whichever page came back: short pages and a
 * total that counted events the user never saw. The preview takes a rule
 * tree, so the server pages and counts the filtered set.
 *
 * Two limits of the deployed server shape this module:
 * - The preview rejects `regexp`/`not_regexp` ("not supported in preview"),
 *   though the OpenAPI spec lists them. The app's patterns are literals joined
 *   by `.*`, sometimes with one `(a|b)` group, which LIKE expresses exactly.
 *   Anything else is left to `residual`, run over the returned page.
 * - The preview has no tag field. A tag filter goes through GET /events
 *   (`tag_id`) instead; see getEvents.
 *
 * Values are typed: ids are numbers, times are RFC 3339 with a zone. A group
 * needs at least one rule.
 */

import type { EventData, EventFilters } from '../types';

export type FilterRule =
  | { field: string; op: string; value?: unknown }
  | { match: 'all' | 'any'; rules: FilterRule[] };

/** More alternatives than this in one pattern is left to the client filter. */
const MAX_LIKE_PATTERNS = 40;

const REGEX_META = /[\\^$+?()[\]{}|.*]/;

/**
 * The v3 server parses times as RFC3339 and rejects a naive datetime
 * ("2026-06-08T19:27:31" => 400 "premature end of input"). Legacy filters
 * carry naive local wall-clock strings, so convert them to a full RFC3339
 * instant. Strings that already carry a zone (Z or +hh:mm) pass through.
 */
export function toV3Timestamp(value: string): string {
  const v = value.trim().replace(' ', 'T');
  if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(v)) return v;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toISOString();
}

/**
 * The LIKE patterns that match what `regex` matches, or null when LIKE can't
 * say it. Handles literal text, `.*`, and `(a|b)` groups of literal text.
 * REGEXP matches anywhere in the value and LIKE matches all of it, hence the
 * surrounding `%`. Both ignore case under ZoneMinder's collation.
 */
export function regexToLikePatterns(regex: string): string[] | null {
  const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');
  let patterns = [''];
  let i = 0;
  while (i < regex.length) {
    if (regex.startsWith('.*', i)) {
      patterns = patterns.map((p) => `${p}%`);
      i += 2;
    } else if (regex[i] === '(') {
      const close = regex.indexOf(')', i);
      if (close < 0) return null;
      const options = regex.slice(i + 1, close).split('|');
      if (options.some((o) => o === '' || REGEX_META.test(o))) return null;
      patterns = patterns.flatMap((p) => options.map((o) => p + escapeLike(o)));
      if (patterns.length > MAX_LIKE_PATTERNS) return null;
      i = close + 1;
    } else if (REGEX_META.test(regex[i])) {
      return null;
    } else {
      patterns = patterns.map((p) => p + escapeLike(regex[i]));
      i += 1;
    }
  }
  return patterns.map((p) => `%${p}%`);
}

/** A rule for "field matches regex" (or does not), or null when it must run client-side. */
function textRule(field: 'cause' | 'notes', regex: string, negate = false): FilterRule | null {
  const patterns = regexToLikePatterns(regex);
  if (!patterns) return null;
  const leaves = patterns.map((value) => ({ field, op: negate ? 'not_like' : 'like', value }));
  if (leaves.length === 1) return leaves[0];
  return { match: negate ? 'all' : 'any', rules: leaves };
}

function toIds(values: readonly string[]): number[] {
  return values.map((v) => Number(v.trim())).filter((n) => Number.isInteger(n));
}

/** Monitor ids of a (possibly comma-separated) monitorId filter. */
export function monitorIdsOf(filters: EventFilters): string[] {
  return filters.monitorId ? filters.monitorId.split(',').map((id) => id.trim()).filter(Boolean) : [];
}

/** A client-side test for one text filter the server could not take. */
function regexTest(regex: string, read: (e: EventData) => string | null | undefined, negate = false) {
  const re = new RegExp(regex, 'i');
  // A null value fails both a match and an exclusion, as it does in MySQL.
  return (e: EventData) => {
    const value = read(e);
    return value != null && re.test(value) !== negate;
  };
}

export interface EventRules {
  /** What the server filters. Empty means "no filter": the preview needs at least one rule. */
  rules: FilterRule[];
  /** What it could not, to run over the page it returns. */
  residual: Array<(e: EventData) => boolean>;
}

/** The monitor filter and the profile's hidden monitors. */
export function monitorRules(filters: EventFilters, excludedMonitorIds: readonly string[]): FilterRule[] {
  const rules: FilterRule[] = [];
  const monitorIds = toIds(monitorIdsOf(filters));
  if (monitorIds.length === 1) rules.push({ field: 'monitor_id', op: 'eq', value: monitorIds[0] });
  else if (monitorIds.length > 1) rules.push({ field: 'monitor_id', op: 'in', value: monitorIds });
  const excluded = toIds(excludedMonitorIds);
  if (excluded.length > 0) rules.push({ field: 'monitor_id', op: 'not_in', value: excluded });
  return rules;
}

/** The cause and notes patterns: a rule each where LIKE can say it, a client test where it can't. */
export function textRules(filters: Pick<EventFilters, 'cause' | 'causeExclude' | 'notesRegexp'>): EventRules {
  const out: EventRules = { rules: [], residual: [] };
  const add = (field: 'cause' | 'notes', regex: string | undefined, negate = false) => {
    if (!regex) return;
    const rule = textRule(field, regex, negate);
    if (rule) out.rules.push(rule);
    else out.residual.push(regexTest(regex, (e) => (field === 'cause' ? e.Event.Cause : e.Event.Notes), negate));
  };
  add('cause', filters.cause);
  add('cause', filters.causeExclude, true);
  add('notes', filters.notesRegexp);
  return out;
}

/** Every rule of an events-list query. `tagIds` is not expressible here. */
export function buildEventRules(filters: EventFilters, excludedMonitorIds: readonly string[]): EventRules {
  const rules = monitorRules(filters, excludedMonitorIds);
  if (filters.startDateTime) rules.push({ field: 'start_time', op: 'gte', value: toV3Timestamp(filters.startDateTime) });
  if (filters.startDateTimeMax) rules.push({ field: 'start_time', op: 'lte', value: toV3Timestamp(filters.startDateTimeMax) });
  if (filters.endDateTime) rules.push({ field: 'end_time', op: 'lte', value: toV3Timestamp(filters.endDateTime) });
  if (filters.minAlarmFrames) rules.push({ field: 'alarm_frames', op: 'gte', value: filters.minAlarmFrames });
  // Legacy only ever filters to archived events; `false` means "no filter".
  if (filters.archived) rules.push({ field: 'archived', op: 'eq', value: 1 });
  const text = textRules(filters);
  rules.push(...text.rules);
  if (filters.eventIds != null) rules.push({ field: 'id', op: 'in', value: toIds(filters.eventIds) });
  return { rules, residual: text.residual };
}
