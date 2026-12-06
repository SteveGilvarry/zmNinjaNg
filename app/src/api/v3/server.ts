/**
 * Server API - v3 (zm-api) implementation.
 *
 * Load, disk usage and memory come from /api/v3/system/status (stats block).
 * Configs/storage/servers map their paginated /api/v3 endpoints to the legacy
 * shapes. Multi-port ZMS streaming is a legacy-only concept and stays null.
 */

import type { ApiClient } from '../client';
import type { Config } from '../types';
import type { Server, Storage, ServerLoad, DiskUsage, ServerStat } from '../legacy/server';
import {
  SystemStatusResponseSchema,
  PaginatedConfigsResponseSchema,
  PaginatedStorageResponseSchema,
  PaginatedServersResponseSchema,
  PaginatedEventsResponseSchema,
} from './types';
import { mapConfig, mapStorage, mapServer } from './mappers';

async function getSystemStats(client: ApiClient) {
  const response = await client.get('/api/v3/system/status', {
    intent: 'Fetch system status',
  });
  return SystemStatusResponseSchema.parse(response.data).stats ?? {};
}

export async function getServers(client: ApiClient): Promise<Server[]> {
  const response = await client.get('/api/v3/servers', {
    params: { page: 1, page_size: 100 },
    intent: 'Fetch servers',
  });
  const page = PaginatedServersResponseSchema.parse(response.data);
  return page.items.map(mapServer);
}

export async function getStorages(client: ApiClient): Promise<Storage[]> {
  const response = await client.get('/api/v3/storage', {
    params: { page: 1, page_size: 100 },
    intent: 'Fetch storage',
  });
  const page = PaginatedStorageResponseSchema.parse(response.data);
  return page.items.map(mapStorage);
}

/** Event total for one storage area, read from a one-row page's `total`. */
export async function getStorageEventCount(client: ApiClient, storageId: string): Promise<number> {
  const response = await client.get('/api/v3/events', {
    params: { storage_id: storageId, page: 1, page_size: 1 },
    intent: `Count events in storage ${storageId}`,
  });
  return PaginatedEventsResponseSchema.parse(response.data).total;
}

/**
 * zm-api's /server-stats has no sort or filter, so finding the newest row
 * would take several requests. /system/status reports the same figures live
 * for the host zm-api runs on, which is the server the console describes, so
 * `since` and `serverId` are not needed. No stats means undefined, and the
 * Server page falls back to getLoad.
 */
export async function getLatestServerStat(
  client: ApiClient,
  _since: string,
  _serverId: string,
): Promise<ServerStat | undefined> {
  const response = await client.get('/api/v3/system/status', { intent: 'Fetch system status' });
  const stats = SystemStatusResponseSchema.parse(response.data).stats;
  if (!stats) return undefined;
  return {
    TimeStamp: new Date().toISOString(),
    CpuLoad: stats.cpu_load,
    CpuUsagePercent: stats.cpu_usage_percent,
    TotalSwap: stats.total_swap,
    FreeSwap: stats.free_swap,
  };
}

/**
 * Whether ZoneMinder is running, from `running` on /system/status. The health
 * check would only prove that zm-api itself answers.
 */
export async function getDaemonCheck(client: ApiClient, _apiBaseUrl?: string): Promise<boolean> {
  try {
    const response = await client.get('/api/v3/system/status', { intent: 'Check ZoneMinder is running' });
    return SystemStatusResponseSchema.parse(response.data).running === true;
  } catch {
    return false;
  }
}

export async function getLoad(client: ApiClient, _apiBaseUrl?: string): Promise<ServerLoad> {
  const stats = await getSystemStats(client);
  return { load: stats.cpu_load ?? 0 };
}

export async function getDiskPercent(client: ApiClient, _apiBaseUrl?: string): Promise<DiskUsage> {
  const stats = await getSystemStats(client);
  // The UI renders `usage` directly as GB (Server.tsx), so convert bytes to GiB.
  const usedBytes = stats.used_disk;
  return {
    usage: usedBytes == null ? undefined : usedBytes / (1024 * 1024 * 1024),
    percent: stats.disk_usage_percent ?? undefined,
  };
}

export async function getConfigs(client: ApiClient): Promise<Config[]> {
  const response = await client.get('/api/v3/configs', {
    params: { page: 1, page_size: 1000 },
    intent: 'Fetch configs',
  });
  const page = PaginatedConfigsResponseSchema.parse(response.data);
  return page.items.map(mapConfig);
}

export async function fetchMinStreamingPort(_client: ApiClient): Promise<number | null> {
  // Multi-port ZMS streaming is a legacy concept; v3 streams via /api/v3/live.
  return null;
}
