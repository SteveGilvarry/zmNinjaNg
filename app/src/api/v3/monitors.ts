/**
 * Monitors API - v3 (zm-api) implementation.
 *
 * Mirrors the public surface of api/legacy/monitors.ts but talks to the JSON
 * /api/v3 endpoints and maps responses back into the app's domain types via
 * api/v3/mappers.ts. The dispatcher in api/monitors.ts forwards to these based
 * on the active profile's backend.
 */

import type { ApiClient } from '../client';
import type { ProfileId } from '../types';
import type {
  MonitorsResponse,
  MonitorData,
  AlarmStatusResponse,
  DaemonStatusResponse,
} from '../types';
import {
  PaginatedMonitorsResponseSchema,
  MonitorResponseSchema,
  MonitorStatusResponseSchema,
  type MonitorStatusResponse,
} from './types';
import { mapMonitorData } from './mappers';
import { log, LogLevel } from '../../lib/logger';
import { filterExcludedMonitors, sortMonitors } from '../../lib/monitor/filters';
import { getExcludedMonitorIds } from '../../lib/profile/profile-settings';

// Pull a full page of monitors in one request; ZoneMinder installs rarely have
// more than a few dozen monitors.
const PAGE_SIZE = 500;

/** Fetch the monitor-status list and key it by monitor id (best-effort). */
async function fetchStatusMap(client: ApiClient): Promise<Map<number, MonitorStatusResponse>> {
  const map = new Map<number, MonitorStatusResponse>();
  try {
    const response = await client.get('/api/v3/monitor-status', {
      intent: 'Fetch monitor statuses',
      params: { page_size: PAGE_SIZE },
    });
    const data = response.data as { items?: unknown[] } | unknown[];
    const items = Array.isArray(data) ? data : (data?.items ?? []);
    for (const item of items) {
      const parsed = MonitorStatusResponseSchema.safeParse(item);
      if (parsed.success) map.set(parsed.data.monitor_id, parsed.data);
    }
  } catch (error) {
    log.api('Failed to fetch v3 monitor statuses; continuing without', LogLevel.DEBUG, { error });
  }
  return map;
}

export async function getMonitors(
  client: ApiClient,
  profileId: ProfileId,
  options?: { includeExcluded?: boolean },
): Promise<MonitorsResponse> {
  const response = await client.get('/api/v3/monitors', {
    intent: 'Fetch monitors list',
    params: { page: 1, page_size: PAGE_SIZE },
  });

  const page = PaginatedMonitorsResponseSchema.parse(response.data);
  const statuses = await fetchStatusMap(client);

  let monitors: MonitorData[] = page.items
    .filter((m) => m.deleted !== 1)
    .map((m) => mapMonitorData(m, statuses.get(m.id)));

  if (!options?.includeExcluded) {
    monitors = filterExcludedMonitors(monitors, getExcludedMonitorIds(profileId));
  }

  // Same order as the legacy backend (refs #527).
  return { monitors: sortMonitors(monitors) };
}

export async function getMonitor(client: ApiClient, monitorId: string): Promise<MonitorData> {
  const response = await client.get(`/api/v3/monitors/${monitorId}`, {
    intent: `Fetch monitor ${monitorId}`,
  });
  const monitor = MonitorResponseSchema.parse(response.data);

  let status: MonitorStatusResponse | undefined;
  try {
    const statusResp = await client.get(`/api/v3/monitor-status/${monitorId}`, {
      intent: `Fetch monitor ${monitorId} status`,
      expectedStatuses: [404],
    });
    const parsed = MonitorStatusResponseSchema.safeParse(statusResp.data);
    if (parsed.success) status = parsed.data;
  } catch {
    // status is optional
  }

  return mapMonitorData(monitor, status);
}

const asInt = (value: unknown) => Number.parseInt(String(value), 10);
/** An emptied FPS box means "no limit", which ZoneMinder stores as 0. */
const asFps = (value: unknown) => (String(value).trim() === '' ? 0 : Number(value));
const asIs = (value: unknown) => value;

/**
 * ZoneMinder's `Monitor[Field]` form keys, which the settings dialog saves,
 * as zm-api's UpdateMonitorRequest fields and types.
 */
const LEGACY_FIELDS: Record<string, { field: string; convert: (value: unknown) => unknown }> = {
  Function: { field: 'function', convert: asIs },
  Capturing: { field: 'capturing', convert: asIs },
  Analysing: { field: 'analysing', convert: asIs },
  Recording: { field: 'recording', convert: asIs },
  // Enabled is vestigial on 1.38 (0 on a capturing monitor); see setMonitorEnabled.
  Enabled: { field: 'capturing', convert: (value) => (value === '1' || value === 1 ? 'Always' : 'None') },
  Name: { field: 'name', convert: asIs },
  // A two-bit mask: bit 0 saves captured frames, bit 1 analysis images.
  SaveJPEGs: { field: 'save_jpe_gs', convert: asInt },
  VideoWriter: { field: 'video_writer', convert: asInt },
  Path: { field: 'path', convert: asIs },
  User: { field: 'user', convert: asIs },
  Pass: { field: 'pass', convert: asIs },
  Method: { field: 'method', convert: asIs },
  MaxFPS: { field: 'max_fps', convert: asFps },
  AlarmMaxFPS: { field: 'alarm_max_fps', convert: asFps },
  Orientation: { field: 'orientation', convert: asIs },
  EventStartCommand: { field: 'event_start_command', convert: asIs },
  EventEndCommand: { field: 'event_end_command', convert: asIs },
};

/**
 * Generic monitor update. Accepts snake_case v3 fields directly, and
 * translates the legacy `Monitor[Field]` bracket keys the settings dialog
 * emits. A bracket key with no translation is refused: dropping it would
 * report a save that never reached the server.
 */
export async function updateMonitor(
  client: ApiClient,
  monitorId: string,
  updates: Record<string, unknown>,
): Promise<void> {
  const body: Record<string, unknown> = {};
  const legacyKey = /^Monitor\[(\w+)\]$/;
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined || value === null) continue;
    const m = key.match(legacyKey);
    if (!m) {
      body[key] = value;
      continue;
    }
    const target = LEGACY_FIELDS[m[1]];
    if (!target) throw new Error(`zm-api has no monitor field for ${m[1]}`);
    body[target.field] = target.convert(value);
  }

  log.api('Updating monitor (v3)', LogLevel.INFO, { monitorId, body });
  await client.patch(`/api/v3/monitors/${monitorId}`, body);
}

export async function changeMonitorFunction(
  client: ApiClient,
  monitorId: string,
  func: 'None' | 'Monitor' | 'Modect' | 'Record' | 'Mocord' | 'Nodect',
): Promise<void> {
  await patchMonitor(client, monitorId, { function: func });
}

export async function updateMonitorCapture(
  client: ApiClient,
  monitorId: string,
  settings: {
    Capturing?: 'None' | 'Ondemand' | 'Always';
    Analysing?: 'None' | 'Always';
    Recording?: 'None' | 'OnMotion' | 'Always';
  },
): Promise<void> {
  const body: Record<string, unknown> = {};
  if (settings.Capturing !== undefined) body.capturing = settings.Capturing;
  if (settings.Analysing !== undefined) body.analysing = settings.Analysing;
  if (settings.Recording !== undefined) body.recording = settings.Recording;
  await patchMonitor(client, monitorId, body);
}

export async function setMonitorEnabled(client: ApiClient, monitorId: string, enabled: boolean): Promise<void> {
  // zm-api's `enabled` is vestigial on 1.38 (0 on a capturing monitor), so toggle capturing.
  await patchMonitor(client, monitorId, { capturing: enabled ? 'Always' : 'None' });
}

/** PATCH /monitors/{id} with a snake_case partial body. */
async function patchMonitor(client: ApiClient, monitorId: string, body: Record<string, unknown>): Promise<void> {
  log.api('Patching monitor (v3)', LogLevel.INFO, { monitorId, body });
  await client.patch(`/api/v3/monitors/${monitorId}`, body);
}

async function alarmControl(client: ApiClient, monitorId: string, action: 'on' | 'off'): Promise<void> {
  await client.patch(`/api/v3/monitors/${monitorId}/alarm`, { action }, {
    intent: `Monitor ${monitorId} alarm ${action}`,
  });
}

/** zm-api's alarm_state words as ZoneMinder's numeric states, which parseAlarmState reads. */
const ALARM_STATE_CODES: Record<string, number> = { idle: 0, prealarm: 1, alarm: 2, alert: 3 };

export async function triggerAlarm(client: ApiClient, monitorId: string): Promise<void> {
  await alarmControl(client, monitorId, 'on');
}

export async function cancelAlarm(client: ApiClient, monitorId: string): Promise<void> {
  await alarmControl(client, monitorId, 'off');
}

/**
 * The alarm endpoint answers with the monitor row, which has no alarm state.
 * The live state is `alarm_state` on GET /monitor-status/{id}, null while the
 * capture process is down.
 */
export async function getAlarmStatus(client: ApiClient, monitorId: string): Promise<AlarmStatusResponse> {
  const response = await client.get(`/api/v3/monitor-status/${monitorId}`, {
    intent: `Fetch monitor ${monitorId} alarm state`,
  });
  const { alarm_state: alarmState } = MonitorStatusResponseSchema.parse(response.data);
  return { status: ALARM_STATE_CODES[alarmState?.toLowerCase() ?? ''] ?? 'unknown' };
}

export async function getDaemonStatus(
  client: ApiClient,
  monitorId: string,
  _daemon: 'zmc' | 'zma',
): Promise<DaemonStatusResponse> {
  // Approximate the legacy daemonStatus probe from the monitor-status row.
  try {
    const response = await client.get(`/api/v3/monitor-status/${monitorId}`, {
      intent: `Fetch monitor ${monitorId} daemon status`,
      expectedStatuses: [404],
    });
    const parsed = MonitorStatusResponseSchema.safeParse(response.data);
    const running = parsed.success && parsed.data.status?.toLowerCase() === 'connected';
    return { status: running ? '1' : '0', statustext: parsed.success ? parsed.data.status : undefined };
  } catch {
    return { status: '0' };
  }
}

// getControl + controlMonitor live in api/v3/controls.ts (PTZ).
