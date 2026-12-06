/**
 * Notifications API - v3 (zm-api) implementation.
 *
 * Push token registrations, ZoneMinder 1.39's Notifications table, as flat
 * JSON at /api/v3/notifications. zm-api only stores the rows: it sends no
 * pushes itself, so delivery depends on the ZoneMinder install behind it.
 *
 * Unlike CakePHP, re-posting a token the caller already registered updates
 * that row (200) instead of failing on the unique index.
 */

import { z } from 'zod';
import type { ApiClient } from '../client';
import type { ZMNotification } from '../notifications';

const PATH = '/api/v3/notifications';

const NotificationRowSchema = z
  .object({
    id: z.coerce.number(),
    user_id: z.coerce.number().nullable().optional(),
    token: z.string(),
    platform: z.enum(['android', 'ios', 'web']).nullable().optional(),
    monitor_list: z.string().nullable().optional(),
    interval: z.coerce.number().optional(),
    push_state: z.enum(['enabled', 'disabled']).nullable().optional(),
    app_version: z.string().nullable().optional(),
    badge_count: z.coerce.number().optional(),
    last_notified_at: z.string().nullable().optional(),
    created_on: z.string().nullable().optional(),
    updated_on: z.string().nullable().optional(),
  })
  .passthrough();

function mapNotification(data: unknown): ZMNotification {
  const row = NotificationRowSchema.parse(data);
  return {
    Id: row.id,
    UserId: row.user_id ?? null,
    Token: row.token,
    Platform: row.platform ?? 'android',
    MonitorList: row.monitor_list ?? null,
    Interval: row.interval ?? 0,
    PushState: row.push_state ?? 'enabled',
    AppVersion: row.app_version ?? null,
    BadgeCount: row.badge_count ?? 0,
    LastNotifiedAt: row.last_notified_at ?? null,
    CreatedOn: row.created_on ?? '',
    UpdatedOn: row.updated_on ?? '',
  };
}

/** Drop the keys the caller left out, so a PATCH changes only what was given. */
function defined(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined && value !== ''));
}

export async function registerToken(
  client: ApiClient,
  params: {
    token: string;
    platform: 'android' | 'ios' | 'web';
    monitorList?: string;
    interval?: number;
    pushState?: 'enabled' | 'disabled';
    appVersion?: string;
    profile?: string;
  },
): Promise<ZMNotification> {
  const response = await client.post(PATH, defined({
    token: params.token,
    platform: params.platform,
    monitor_list: params.monitorList,
    interval: params.interval,
    push_state: params.pushState,
    app_version: params.appVersion,
    profile: params.profile?.slice(0, 128),
  }));
  return mapNotification(response.data);
}

export async function updateNotification(
  client: ApiClient,
  id: number,
  params: Partial<{ monitorList: string; interval: number; pushState: 'enabled' | 'disabled'; badgeCount: number }>,
): Promise<ZMNotification> {
  // monitor_list may be cleared to "" (all monitors), so it is kept when empty.
  const body: Record<string, unknown> = defined({
    interval: params.interval,
    push_state: params.pushState,
    badge_count: params.badgeCount,
  });
  if (params.monitorList !== undefined) body.monitor_list = params.monitorList;
  const response = await client.patch(`${PATH}/${id}`, body);
  return mapNotification(response.data);
}

export async function deleteNotification(client: ApiClient, id: number): Promise<void> {
  await client.delete(`${PATH}/${id}`);
}

/** zm-api always routes this; a 404 would mean a build older than the feature. */
export async function checkNotificationsApiSupport(client: ApiClient): Promise<boolean> {
  try {
    await client.get(PATH);
    return true;
  } catch (e: unknown) {
    if ((e as { status?: number })?.status === 404) return false;
    throw e;
  }
}
