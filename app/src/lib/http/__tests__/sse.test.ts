/**
 * Server-Sent Events over fetch: the parser sees whatever chunk boundaries
 * the network picks, so every case here is fed in pieces.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSseParser, httpEventStream, type SseMessage } from '../sse';

function parse(...chunks: string[]): SseMessage[] {
  const out: SseMessage[] = [];
  const feed = createSseParser((m) => out.push(m));
  for (const chunk of chunks) feed(chunk);
  return out;
}

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe('createSseParser', () => {
  it('reads the event name, data and id of a message', () => {
    expect(parse('event: event_start\nid: 42\ndata: {"a":1}\n\n')).toEqual([
      { event: 'event_start', id: '42', data: '{"a":1}' },
    ]);
  });

  it('joins a message split across chunks, even mid-line', () => {
    expect(parse('event: alarm', '_state\nda', 'ta: x\n', '\n')).toEqual([{ event: 'alarm_state', data: 'x' }]);
  });

  it('names an unnamed message "message" and joins data lines with a newline', () => {
    expect(parse('data: one\ndata: two\n\n')).toEqual([{ event: 'message', data: 'one\ntwo' }]);
  });

  it('skips heartbeat comments and blocks with no data', () => {
    expect(parse(': keep-alive\n\n', 'event: lagged\n\n', 'data: x\n\n')).toEqual([{ event: 'message', data: 'x' }]);
  });

  it('reads CRLF line endings, including one split between chunks', () => {
    expect(parse('data: x\r', '\n\r\n', 'data: y\r\n\r\n')).toEqual([
      { event: 'message', data: 'x' },
      { event: 'message', data: 'y' },
    ]);
  });

  it('holds a message back until its blank line arrives', () => {
    expect(parse('data: x\n')).toEqual([]);
  });
});

describe('httpEventStream', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the caller headers and delivers each message until the stream ends', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(streamOf('data: 1\n\n', 'data: 2\n\n'), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const onOpen = vi.fn();
    const seen: string[] = [];

    await httpEventStream('http://zm.local:8080/api/v3/events/stream', {
      headers: { Authorization: 'Bearer tok' },
      onOpen,
      onMessage: (m) => seen.push(m.data),
    });

    expect(seen).toEqual(['1', '2']);
    expect(onOpen).toHaveBeenCalledTimes(1);
    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer tok');
    expect(headers.get('Accept')).toBe('text/event-stream');
  });

  it('rejects with the status and body of a refused stream, and never opens', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ kind: 'PERMISSION_DENIED_ERROR' }), { status: 403, statusText: 'Forbidden' })));
    const onOpen = vi.fn();

    await expect(
      httpEventStream('http://zm.local:8080/api/v3/events/stream', { onOpen, onMessage: vi.fn() }),
    ).rejects.toMatchObject({ status: 403, data: { kind: 'PERMISSION_DENIED_ERROR' } });
    expect(onOpen).not.toHaveBeenCalled();
  });
});
