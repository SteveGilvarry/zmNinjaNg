/**
 * The follower of zm-api's live event stream, against a scripted transport:
 * each httpEventStream call is a connection the test opens, feeds and ends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventStreamOptions } from '../../lib/http';

interface Connection {
  url: string;
  options: EventStreamOptions;
  end: () => void;
  fail: (error: unknown) => void;
}
const { connections, mockHttpEventStream } = vi.hoisted(() => {
  const connections: Connection[] = [];
  const mockHttpEventStream = vi.fn(
    (url: string, options: EventStreamOptions) =>
      new Promise<void>((resolve, reject) => {
        connections.push({ url, options, end: resolve, fail: reject });
        options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }),
  );
  return { connections, mockHttpEventStream };
});
vi.mock('../../lib/http', () => ({ httpEventStream: mockHttpEventStream }));
vi.mock('../../lib/logger', () => ({
  log: { notifications: vi.fn() },
  LogLevel: { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3, NONE: 4 },
}));

import { followEventStream, type StreamEvent } from '../eventStream';

const eventMessage = (type: string, id: number, extra: Record<string, unknown> = {}) => ({
  event: type,
  id: String(id),
  data: JSON.stringify({ type, event_id: id, monitor_id: 3, cause: 'Motion', notes: null, ...extra }),
});

function makeDeps() {
  const events: StreamEvent[] = [];
  return {
    events,
    apiUrl: 'http://zm.local:8080',
    getFreshAccessToken: vi.fn(async (): Promise<string | null> => 'tok-1'),
    getRetryDelayMs: vi.fn(() => 30_000),
    onEvent: (event: StreamEvent) => events.push(event),
    onUnavailable: vi.fn(),
  };
}

/** Let the follower's pending awaits run. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('followEventStream', () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    connections.length = 0;
    mockHttpEventStream.mockClear();
  });
  afterEach(() => {
    stop?.();
    vi.useRealTimers();
  });

  it('opens the stream with the token in a header and passes on each event', async () => {
    const deps = makeDeps();
    stop = followEventStream(deps);
    await settle();

    expect(connections[0].url).toBe('http://zm.local:8080/api/v3/events/stream');
    expect(connections[0].options.headers).toEqual({ Authorization: 'Bearer tok-1' });

    connections[0].options.onOpen?.();
    connections[0].options.onMessage(eventMessage('event_start', 41, { notes: 'detected:person' }));

    expect(deps.events).toEqual([
      { type: 'event_start', eventId: 41, monitorId: 3, cause: 'Motion', notes: 'detected:person' },
    ]);
  });

  it('drops alarm states and messages it cannot read', async () => {
    const deps = makeDeps();
    stop = followEventStream(deps);
    await settle();

    const { onMessage } = connections[0].options;
    onMessage({ event: 'alarm_state', data: '{"type":"alarm_state","monitor_id":1,"state":"alarm","score":9}' });
    onMessage({ event: 'event_start', data: 'not json' });
    onMessage({ event: 'event_start', data: '{"monitor_id":1}' });

    expect(deps.events).toEqual([]);
  });

  // The server ends the stream when the access token expires.
  it('reopens a stream the server ended, with a fresh token and the last event id', async () => {
    const deps = makeDeps();
    stop = followEventStream(deps);
    await settle();
    connections[0].options.onOpen?.();
    connections[0].options.onMessage(eventMessage('event_start', 41));
    connections[0].options.onMessage(eventMessage('event_end', 40));

    deps.getFreshAccessToken.mockResolvedValue('tok-2');
    connections[0].end();
    await vi.advanceTimersByTimeAsync(1000);

    expect(connections).toHaveLength(2);
    expect(connections[1].url).toBe('http://zm.local:8080/api/v3/events/stream?since=41');
    expect(connections[1].options.headers).toEqual({ Authorization: 'Bearer tok-2' });
    expect(deps.onUnavailable).not.toHaveBeenCalled();
  });

  it('reopens after the last id when the server says this subscriber lagged', async () => {
    const deps = makeDeps();
    stop = followEventStream(deps);
    await settle();
    connections[0].options.onOpen?.();
    connections[0].options.onMessage(eventMessage('event_start', 7));
    connections[0].options.onMessage({ event: 'lagged', data: '12' });
    await vi.advanceTimersByTimeAsync(1000);

    expect(connections).toHaveLength(2);
    expect(connections[1].url).toContain('?since=7');
  });

  it('reports a stream that never opened once and does not try again', async () => {
    const deps = makeDeps();
    stop = followEventStream(deps);
    await settle();

    connections[0].fail(Object.assign(new Error('HTTP 404'), { status: 404 }));
    await vi.advanceTimersByTimeAsync(120_000);

    expect(deps.onUnavailable).toHaveBeenCalledTimes(1);
    expect(connections).toHaveLength(1);
  });

  it('retries a stream that dropped after working, at the caller\'s retry delay', async () => {
    const deps = makeDeps();
    stop = followEventStream(deps);
    await settle();
    connections[0].options.onOpen?.();

    connections[0].fail(new TypeError('network error'));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(connections).toHaveLength(2);
    expect(deps.onUnavailable).not.toHaveBeenCalled();
  });

  it('closes the connection on stop and opens no other', async () => {
    const deps = makeDeps();
    stop = followEventStream(deps);
    await settle();
    connections[0].options.onOpen?.();

    stop();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(connections[0].options.signal?.aborted).toBe(true);
    expect(connections).toHaveLength(1);
    expect(deps.onUnavailable).not.toHaveBeenCalled();
  });
});
