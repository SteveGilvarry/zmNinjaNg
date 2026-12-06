/**
 * Follows zm-api's live event stream (GET /api/v3/events/stream) for one
 * profile and keeps it open: the server ends the stream when the access token
 * expires, so a clean end is routine and is answered by reopening with a
 * fresh token and the last event id, which makes the server replay what
 * started in between.
 *
 * A stream that never opens at all (an older zm-api, a platform that cannot
 * stream, a certificate the page does not trust) is reported once through
 * `onUnavailable`, and the caller goes back to polling.
 */

import { z } from 'zod';
import { httpEventStream } from '../lib/http';
import { v3Url } from '../lib/v3-url-builder';
import { V3_EVENT_STREAM_PATH } from '../lib/zm/zm-constants';
import { NOTIFICATIONS_SERVICE } from '../lib/zmninja-ng-constants';
import { log, LogLevel } from '../lib/logger';

const STREAM_EVENT_TYPES = ['event_start', 'event_updated', 'event_end'] as const;

const StreamEventSchema = z.object({
  event_id: z.coerce.number().int(),
  monitor_id: z.coerce.number().int(),
  cause: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
});

/** One event message of the stream. `event_updated` means its notes changed. */
export interface StreamEvent {
  type: (typeof STREAM_EVENT_TYPES)[number];
  eventId: number;
  monitorId: number;
  cause: string | null;
  notes: string | null;
}

export interface EventStreamDeps {
  /** The zm-api address of the profile. */
  apiUrl: string;
  getFreshAccessToken: () => Promise<string | null>;
  /** How long to wait before reopening a stream that failed. */
  getRetryDelayMs: () => number;
  onEvent: (event: StreamEvent) => void;
  /** The stream could not be opened even once. Called at most once; nothing is retried after it. */
  onUnavailable: () => void;
}

function parseStreamEvent(type: string, data: string): StreamEvent | null {
  const known = STREAM_EVENT_TYPES.find((t) => t === type);
  if (!known) return null;
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return null;
  }
  const parsed = StreamEventSchema.safeParse(json);
  if (!parsed.success) return null;
  const { event_id, monitor_id, cause, notes } = parsed.data;
  return { type: known, eventId: event_id, monitorId: monitor_id, cause: cause ?? null, notes: notes ?? null };
}

/** Start following the stream. Returns a function that stops it for good. */
export function followEventStream(deps: EventStreamDeps): () => void {
  let stopped = false;
  let everOpened = false;
  let lastEventId: number | undefined;
  let controller: AbortController | null = null;
  let wake: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, ms);
    });

  /** One connection, from open to close. Resolves true when the server ended it in good order. */
  const connectOnce = async (): Promise<boolean> => {
    const token = await deps.getFreshAccessToken();
    if (stopped) return false;
    if (!token) throw new Error('No access token for the event stream');

    const abort = new AbortController();
    controller = abort;
    let lagged = false;
    const url = v3Url(deps.apiUrl, V3_EVENT_STREAM_PATH) + (lastEventId !== undefined ? `?since=${lastEventId}` : '');
    try {
      await httpEventStream(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: abort.signal,
        onOpen: () => {
          everOpened = true;
          log.notifications('Event stream open', LogLevel.INFO, { resumedAfter: lastEventId });
        },
        onMessage: (message) => {
          if (message.event === 'lagged') {
            // The server dropped messages for this subscriber; reopening
            // with the last id makes it replay them.
            lagged = true;
            abort.abort();
            return;
          }
          const event = parseStreamEvent(message.event, message.data);
          if (!event) return;
          if (lastEventId === undefined || event.eventId > lastEventId) lastEventId = event.eventId;
          deps.onEvent(event);
        },
      });
      return true;
    } catch (error) {
      if (lagged) return true;
      throw error;
    }
  };

  const run = async () => {
    while (!stopped) {
      let delay: number = NOTIFICATIONS_SERVICE.eventStreamReopenMs;
      try {
        await connectOnce();
      } catch (error) {
        if (stopped) return;
        if (!everOpened) {
          log.notifications('Event stream unavailable', LogLevel.WARN, error);
          deps.onUnavailable();
          return;
        }
        log.notifications('Event stream dropped; will reopen', LogLevel.WARN, error);
        delay = deps.getRetryDelayMs();
      }
      if (stopped) return;
      await pause(delay);
    }
  };
  void run();

  return () => {
    stopped = true;
    controller?.abort();
    if (timer) clearTimeout(timer);
    wake?.();
  };
}
