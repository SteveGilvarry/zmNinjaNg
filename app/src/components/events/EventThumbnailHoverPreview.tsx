/**
 * Event Thumbnail Hover Preview
 *
 * Wrapper that plays the event on hover. On a legacy profile it plays via
 * ZMS: a fresh connkey is generated when the preview opens; on close,
 * CMD_QUIT is sent to tear down the stream. On a zm-api profile, which has
 * no ZMS, it plays the recorded MP4 (V3EventHoverPlayer).
 */

import { useEffect, useMemo, type ReactNode } from 'react';
import { HoverPreview } from '../ui/hover-preview';
import { resolveMinStreamingPort } from '../../lib/monitor/multiport';
import { useCurrentProfile, useProfileById } from '../../hooks/useCurrentProfile';
import { useFreshAccessToken } from '../../hooks/useFreshAccessToken';
import { getEventZmsUrl, getZmsControlUrl } from '../../lib/zm/url-builder';
import { log, LogLevel } from '../../lib/logger';
import { ZMS_COMMANDS } from '../../lib/zm/zm-constants';
import { sendDelayedCmdQuit, cancelPendingQuit } from '../../lib/zm/zms-quit';
import { DEFAULT_HOVER_PREVIEW_PLAYBACK_RATE } from '../../stores/settings';
import { useZmsEventProgress, type ZmsProbe } from '../../hooks/useZmsEventProgress';
import { asProfileId, type Event } from '../../api/types';
import { V3EventHoverPlayer } from './V3EventHoverPlayer';

export interface EventZmsHoverDescriptor {
  eventId: string;
  monitorId: string;
  name?: string;
  /** All mode only: the owning profile, so the ZMS stream is built against
   *  THAT profile's portal/token instead of the (absent or wrong) current
   *  profile (refs #337 Task 2). Undefined in single mode. Plain string:
   *  callers carry this off a timeline/event row, which isn't branded
   *  ProfileId end-to-end. */
  profileId?: string;
}

interface EventThumbnailHoverPreviewProps {
  event: Event;
  aspectRatio: number;
  /** All mode only: this event's owning profile (refs #337 Task 2). */
  profileId?: string;
  /** Legacy props (kept for API compatibility, unused in ZMS playback path) */
  urls?: string[];
  cacheKey?: string;
  alt?: string;
  children: ReactNode;
}

export function EventThumbnailHoverPreview({
  event,
  aspectRatio,
  profileId,
  children,
}: EventThumbnailHoverPreviewProps) {
  return (
    <HoverPreview
      aspectRatio={aspectRatio}
      testId="event-thumbnail-hover-preview"
      renderPreview={() => (
        <EventZmsHoverPlayer
          descriptor={{ eventId: event.Id, monitorId: event.MonitorId, name: event.Name, profileId }}
        />
      )}
    >
      {children}
    </HoverPreview>
  );
}

interface HoverPlayerProps {
  descriptor: EventZmsHoverDescriptor;
  onProbe?: (probe: ZmsProbe) => void;
}

/**
 * Inner player, only mounted while the preview is open. Picks the player for
 * the owning profile's backend; branching in this thin wrapper keeps the hook
 * order in each player unconditional. With `onProbe`, the event plays once
 * instead of looping and reports its progress (Sequence play, refs #534).
 */
export function EventZmsHoverPlayer({ descriptor, onProbe }: HoverPlayerProps) {
  const ownerProfileId = descriptor.profileId ? asProfileId(descriptor.profileId) : undefined;
  const { profile: ownerProfile } = useProfileById(ownerProfileId);
  // Previews are selection-scoped: they follow the current selection, not
  // the owning server (refs #536).
  const { settings: selectionSettings } = useCurrentProfile();
  const { token, isFresh } = useFreshAccessToken(ownerProfileId);

  if (ownerProfile?.backend !== 'zmapi-v3') {
    return <ZmsHoverPlayer descriptor={descriptor} onProbe={onProbe} />;
  }
  return (
    <V3EventHoverPlayer
      baseUrl={ownerProfile.apiUrl}
      eventId={descriptor.eventId}
      token={isFresh ? token : null}
      rate={selectionSettings.hoverPreviewPlaybackRate ?? DEFAULT_HOVER_PREVIEW_PLAYBACK_RATE}
      name={descriptor.name}
      onProbe={onProbe}
    />
  );
}

/**
 * The ZMS player. Mount: new connkey + event ZMS stream. Unmount: CMD_QUIT.
 * With `onProbe` it holds the last frame and polls the stream's status.
 */
function ZmsHoverPlayer({ descriptor, onProbe }: HoverPlayerProps) {
  const ownerProfileId = descriptor.profileId ? asProfileId(descriptor.profileId) : undefined;
  const { profile: ownerProfile, settings } = useProfileById(ownerProfileId);
  // Previews are selection-scoped: they follow the current selection, not
  // the owning server (refs #536).
  const { settings: selectionSettings } = useCurrentProfile();
  const { token: accessToken, isFresh: isAccessTokenFresh } = useFreshAccessToken(ownerProfileId);

  const connkey = useMemo(
    () => Math.floor(Math.random() * 1_000_000_000).toString(),
    [],
  );

  const portalUrl = ownerProfile?.portalUrl ?? '';
  const tokenOpts = {
    token: accessToken ?? undefined,
    apiUrl: ownerProfile?.apiUrl,
    minStreamingPort: resolveMinStreamingPort(ownerProfile?.minStreamingPort, settings.forceDisableMultiPort),
    monitorId: descriptor.monitorId,
  };

  const rate = selectionSettings.hoverPreviewPlaybackRate ?? DEFAULT_HOVER_PREVIEW_PLAYBACK_RATE;

  const streamUrl = portalUrl && isAccessTokenFresh
    ? getEventZmsUrl(portalUrl, descriptor.eventId, {
        ...tokenOpts,
        connkey,
        rate,
        maxfps: 30,
        replay: onProbe ? 'none' : 'single',
      })
    : '';

  useZmsEventProgress(
    streamUrl ? getZmsControlUrl(portalUrl, ZMS_COMMANDS.cmdQuery, connkey, tokenOpts) : '',
    onProbe
  );

  // Log when hover playback starts. Tear down the zms process on unmount,
  // but delay it so StrictMode's dev-mode remount can cancel the CMD_QUIT
  // and keep reusing the same connkey. A re-hover mounts a fresh instance
  // with a new connkey, so the old stream's quit still fires.
  useEffect(() => {
    // If a quit was pending for this connkey (dev remount), cancel it.
    // Otherwise, log the new start.
    const hadPendingQuit = cancelPendingQuit(connkey);
    if (!hadPendingQuit && streamUrl) {
      log.zmsEventPlayer('Hover preview stream started', LogLevel.INFO, {
        eventId: descriptor.eventId,
        monitorId: descriptor.monitorId,
        connkey,
        url: streamUrl,
      });
    }

    return () => {
      if (!portalUrl) return;
      const controlUrl = getZmsControlUrl(portalUrl, ZMS_COMMANDS.cmdQuit, connkey, tokenOpts);
      sendDelayedCmdQuit(controlUrl, connkey, {
        timeoutMs: settings.apiTimeoutSeconds > 0 ? settings.apiTimeoutSeconds * 1000 : undefined,
        logContext: { eventId: descriptor.eventId, monitorId: descriptor.monitorId },
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!streamUrl) {
    return <div className="w-full h-full bg-black" />;
  }

  return (
    <img
      src={streamUrl}
      alt={descriptor.name ?? ''}
      className="w-full h-full object-contain bg-black"
    />
  );
}
