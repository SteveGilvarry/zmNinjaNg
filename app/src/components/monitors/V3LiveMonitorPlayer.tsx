/**
 * V3LiveMonitorPlayer - live view for zm-api (v3) profiles.
 *
 * In Streaming mode it renders a <video> driven by useV3LiveStream
 * (WebRTC-first, HLS fallback). In Snapshot mode, the default, it renders a
 * still from the snapshot endpoint (useV3Snapshot) and opens no live session,
 * so a Monitors page full of cards does not start one stream per card. A
 * paused tile holds no live session either. Selected by LiveMonitorPlayer when
 * the profile's backend is 'zmapi-v3'; the legacy ZMS/go2rtc player is
 * untouched.
 */

import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { Monitor, Profile } from '../../api/types';
import { PROBE_PROFILE_ID } from '../../api/types';
import { useV3LiveStream } from '../../hooks/useV3LiveStream';
import { useV3Snapshot } from '../../hooks/useV3Snapshot';
import { useViewPrefs } from '../../hooks/useViewPrefs';
import { getRotatedMediaStyle } from '../../lib/monitor-rotation';
import { usePermissions } from '../../hooks/usePermissions';
import { canViewStream } from '../../lib/permissions/zm-permissions';
import { VideoOff, ShieldOff } from 'lucide-react';

export interface V3LiveMonitorPlayerProps {
  monitor: Monitor;
  profile: Profile | null;
  className?: string;
  objectFit?: 'contain' | 'cover' | 'fill' | 'none' | 'scale-down';
  showControls?: boolean;
  externalMediaRef?: React.RefObject<HTMLImageElement | HTMLVideoElement | null>;
  muted?: boolean;
  onLoad?: () => void;
  onProtocolChange?: (protocol: string) => void;
  /** Overrides the Streaming Mode setting; the monitor detail page forces 'streaming'. */
  forceViewMode?: 'streaming' | 'snapshot';
  /** Hold no live session and stop refreshing stills. */
  paused?: boolean;
}

export function V3LiveMonitorPlayer({
  monitor,
  profile,
  className = '',
  objectFit = 'contain',
  showControls = false,
  externalMediaRef,
  muted = true,
  onLoad,
  onProtocolChange,
  forceViewMode,
  paused = false,
}: V3LiveMonitorPlayerProps) {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const baseUrl = profile?.apiUrl ?? '';

  // Only a denial closes the gate. On v3 this is usually a real answer, since
  // /api/v3/me reports Stream for every account; on legacy the column is often
  // unknown, and unknown must keep streaming or an account that may stream
  // loses video for no reason.
  const { permissions } = usePermissions(profile?.id);
  const streamDenied = canViewStream(permissions) === 'denied';

  // The owning profile's Streaming Mode (the aggregate's while aggregating).
  const viewPrefs = useViewPrefs(profile?.id);
  const viewMode = forceViewMode ?? viewPrefs.viewMode;
  const snapshotMode = viewMode === 'snapshot';
  const canStream = !!baseUrl && !!profile && !streamDenied;

  const snapshot = useV3Snapshot({
    profileId: profile?.id,
    monitorId: monitor.Id,
    baseUrl,
    enabled: canStream && snapshotMode,
    paused,
  });

  const { status, protocol, error } = useV3LiveStream({
    // The owning profile, not the current one: an All-mode montage tile streams
    // from the server its monitor belongs to.
    profileId: profile?.id ?? PROBE_PROFILE_ID,
    monitorId: monitor.Id,
    baseUrl,
    videoRef,
    enabled: canStream && !snapshotMode && !paused,
  });

  // Surface the chosen protocol and a load signal to the parent.
  useEffect(() => {
    if (protocol) onProtocolChange?.(protocol);
  }, [protocol, onProtocolChange]);

  useEffect(() => {
    if (status === 'webrtc' || status === 'hls') onLoad?.();
  }, [status, onLoad]);

  // Keep an external media ref (used by montage/fullscreen) in sync.
  useEffect(() => {
    if (externalMediaRef) externalMediaRef.current = snapshotMode ? imageRef.current : videoRef.current;
  }, [externalMediaRef, snapshotMode, snapshot.src]);

  // Ahead of the error branch: a refusal is not a stream failure, and saying
  // "unavailable" would send the user hunting for a problem with the server.
  if (streamDenied) {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-2 bg-muted/30 p-3 text-center ${className}`}
        data-testid="v3-video-player-no-permission"
      >
        <ShieldOff className="h-8 w-8 text-muted-foreground/40" aria-hidden="true" />
        <p className="text-xs text-muted-foreground">{t('monitors.stream_permission_denied')}</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className={`flex flex-col items-center justify-center bg-black/90 text-muted-foreground ${className}`}>
        <VideoOff className="w-8 h-8 mb-2" />
        <span className="text-xs">{t('monitors.stream_failed', 'Stream unavailable')}</span>
      </div>
    );
  }

  // Apply the monitor's Orientation (e.g. ROTATE_90) so rotated cameras display
  // upright, filling the container.
  const { container, media } = getRotatedMediaStyle(monitor.Orientation, objectFit);

  if (snapshotMode) {
    return (
      <div className={`relative overflow-hidden ${className}`} style={{ width: '100%', height: '100%', ...container }}>
        {snapshot.src && (
          <img
            ref={imageRef}
            src={snapshot.src}
            alt={monitor.Name}
            style={media}
            onLoad={() => { snapshot.onSettled(); onLoad?.(); }}
            onError={snapshot.onSettled}
            data-testid="v3-snapshot-image"
          />
        )}
      </div>
    );
  }

  return (
    <div className={`relative overflow-hidden ${className}`} style={{ width: '100%', height: '100%', ...container }}>
      <video
        ref={videoRef}
        style={media}
        muted={muted}
        autoPlay
        playsInline
        controls={showControls}
        data-testid="v3-live-video"
        data-stream-status={status}
      >
        {/* A live camera has no captions; the empty track says so explicitly.
            See V3EventPlayer for the same reasoning. */}
        <track kind="captions" />
      </video>
    </div>
  );
}
