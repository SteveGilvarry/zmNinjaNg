/**
 * useV3Snapshot - a periodically refreshed still for a zm-api (v3) monitor.
 *
 * Snapshot mode on v3: an <img> pointed at GET /api/v3/monitors/{id}/snapshot,
 * re-requested every `snapshotRefreshInterval` seconds of the owning profile.
 * No live session is opened. The token rides in the query string because an
 * <img> cannot send an Authorization header.
 *
 * A refresh is skipped while the previous still is still loading: assigning a
 * new src to a pending <img> cancels the load, so on a slow server every tick
 * would cancel the last one and the tile would never paint (the legacy path
 * learned this in refs #507). The in-flight ceiling stops a request that never
 * settles from holding the tile for good.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProfileId } from '../api/types';
import { useFreshAccessToken } from './useFreshAccessToken';
import { useProfileById } from './useCurrentProfile';
import { v3SnapshotUrl } from '../lib/v3-url-builder';
import { ZM_INTEGRATION } from '../lib/zmninja-ng-constants';

export interface UseV3SnapshotOptions {
  profileId: ProfileId | undefined;
  monitorId: string;
  baseUrl: string;
  enabled: boolean;
  /** Keep the last still on screen but stop refreshing it. */
  paused: boolean;
}

export interface UseV3SnapshotResult {
  /** Undefined until the profile has a usable token. */
  src: string | undefined;
  /** Call from the <img>'s load and error handlers. */
  onSettled: () => void;
}

export function useV3Snapshot({
  profileId,
  monitorId,
  baseUrl,
  enabled,
  paused,
}: UseV3SnapshotOptions): UseV3SnapshotResult {
  const { token, isFresh } = useFreshAccessToken(profileId);
  const { settings } = useProfileById(profileId);
  const [cacheBuster, setCacheBuster] = useState(() => Date.now());
  // When the current still started loading; 0 once it has settled. Null means
  // the first still is in flight and the effect has not stamped it yet.
  const pendingSinceRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled || paused) return;
    if (pendingSinceRef.current === null) pendingSinceRef.current = Date.now();
    const interval = setInterval(() => {
      const pendingSince = pendingSinceRef.current ?? Date.now();
      if (pendingSince !== 0 && Date.now() - pendingSince < ZM_INTEGRATION.snapshotInFlightCeilingMs) {
        return;
      }
      pendingSinceRef.current = Date.now();
      // Strictly increasing, so two ticks in one millisecond still change the URL.
      setCacheBuster((prev) => Math.max(Date.now(), prev + 1));
    }, settings.snapshotRefreshInterval * 1000);
    return () => clearInterval(interval);
  }, [enabled, paused, settings.snapshotRefreshInterval]);

  const onSettled = useCallback(() => {
    pendingSinceRef.current = 0;
  }, []);

  const src =
    enabled && baseUrl && isFresh ? v3SnapshotUrl(baseUrl, monitorId, token, cacheBuster) : undefined;

  return { src, onSettled };
}
