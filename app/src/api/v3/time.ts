/**
 * Time API - v3 (zm-api) implementation.
 *
 * The server's timezone is `timezone` on GET /api/v3/system/locale. A failed
 * read throws, as legacy's does, so a caller keeps the timezone it already
 * has instead of saving the device's as the server's.
 */

import type { ApiClient } from '../client';
import { SystemLocaleResponseSchema } from './types';

/** `token` is used when the auth store holds none yet. */
export async function getServerTimeZone(client: ApiClient, token?: string): Promise<string> {
  const response = await client.get('/api/v3/system/locale', {
    intent: 'Fetch server timezone',
    ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
  });
  return SystemLocaleResponseSchema.parse(response.data).timezone;
}
