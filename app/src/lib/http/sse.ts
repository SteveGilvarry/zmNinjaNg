/**
 * Server-Sent Events over fetch.
 *
 * The browser's EventSource cannot send an Authorization header, and zm-api's
 * streams take the token nowhere else, so the stream is read off a fetch
 * response body instead.
 *
 * Web and desktop only. The native HTTP plugin returns a response whole, so a
 * stream that never ends would never arrive; callers fall back to polling
 * there.
 */

import { Platform } from '../platform';
import { createHttpError } from './types';
import { normalizeHeaders } from './encoding';

export interface SseMessage {
  /** The `event:` field; "message" when the server sent none. */
  event: string;
  /** The `data:` lines, joined with a newline. */
  data: string;
  /** The `id:` field of this message, when it has one. */
  id?: string;
}

export interface EventStreamOptions {
  headers?: Record<string, string>;
  /** Abort to close the stream; the returned promise then rejects with the abort. */
  signal?: AbortSignal;
  /** Called once the server has answered 2xx, before the first message. */
  onOpen?: () => void;
  onMessage: (message: SseMessage) => void;
}

/**
 * A parser fed the response text in whatever pieces it arrives. Comments and
 * blocks without data are dropped, as the SSE format says.
 */
export function createSseParser(onMessage: (message: SseMessage) => void): (chunk: string) => void {
  let buffer = '';
  let event = '';
  let id: string | undefined;
  let data: string[] = [];

  const dispatch = () => {
    if (data.length > 0) {
      onMessage({ event: event || 'message', data: data.join('\n'), ...(id !== undefined ? { id } : {}) });
    }
    event = '';
    id = undefined;
    data = [];
  };

  const readLine = (line: string) => {
    if (line === '') return dispatch();
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
    else if (field === 'id') id = value;
  };

  return (chunk) => {
    buffer += chunk;
    for (;;) {
      const end = buffer.search(/[\r\n]/);
      if (end < 0) return;
      // A CR that ends the buffer may be half of a CRLF still in transit.
      if (buffer[end] === '\r' && end === buffer.length - 1) return;
      const terminator = buffer.startsWith('\r\n', end) ? 2 : 1;
      readLine(buffer.slice(0, end));
      buffer = buffer.slice(end + terminator);
    }
  };
}

/**
 * Open an event stream and deliver its messages until the server closes it.
 *
 * Resolves when the stream ends. Rejects with an HttpError when the server
 * refuses it, and with the underlying error when the connection fails or
 * `signal` aborts. Reconnecting is the caller's job.
 */
export async function httpEventStream(url: string, options: EventStreamOptions): Promise<void> {
  if (Platform.isNative) throw new Error('Event streams are not supported on this platform');

  const response = await fetch(url, {
    headers: { ...options.headers, Accept: 'text/event-stream' },
    signal: options.signal,
  });
  if (!response.ok) {
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON: keep the text.
    }
    throw createHttpError(response.status, response.statusText, body, normalizeHeaders(response.headers));
  }
  if (!response.body) throw new Error('Event stream response has no body');

  options.onOpen?.();
  const feed = createSseParser(options.onMessage);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    feed(decoder.decode(value, { stream: true }));
  }
}
