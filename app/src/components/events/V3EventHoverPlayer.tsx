/**
 * V3EventHoverPlayer - hover and Sequence playback of an event on a zm-api
 * (v3) profile.
 *
 * zm-api has no nph-zms, so there is no server-paced MJPEG stream to point an
 * <img> at. The event's recorded MP4 plays in a muted <video> instead, and the
 * preview speed is set on the element. Progress comes from the element's own
 * events, in the probe shape Sequence play reads from a ZMS stream's status
 * polls (hooks/useZmsEventProgress.ts).
 */

import { useEffect, useRef } from 'react';
import { v3EventVideoUrl } from '../../lib/v3-url-builder';
import { MEDIA_TIMEUPDATE_INTERVAL_MS } from '../../lib/zmninja-ng-constants';
import type { ZmsProbe } from '../../hooks/useZmsEventProgress';

const DONE: ZmsProbe = { fraction: 1, ahead: 1, remainingMs: 0, misses: 0, done: true };

export interface V3EventHoverPlayerProps {
  /** The owning profile's zm-api base URL. */
  baseUrl: string;
  eventId: string;
  /** A fresh access token, or null while one is being fetched. */
  token: string | null;
  /** Playback speed as a multiple. */
  rate: number;
  name?: string;
  /** Given by Sequence play: the event plays once and reports each step. */
  onProbe?: (probe: ZmsProbe) => void;
}

export function V3EventHoverPlayer({ baseUrl, eventId, token, rate, name, onProbe }: V3EventHoverPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // A new source resets playbackRate to defaultPlaybackRate, so set both.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.defaultPlaybackRate = rate;
    video.playbackRate = rate;
  }, [rate, token]);

  if (!baseUrl || !token) {
    return <div className="w-full h-full bg-black" />;
  }

  const reportProgress = () => {
    const video = videoRef.current;
    if (!onProbe || !video || !(video.duration > 0)) return;
    const { currentTime, duration } = video;
    const nextStepSeconds = (MEDIA_TIMEUPDATE_INTERVAL_MS / 1000) * rate;
    onProbe({
      fraction: Math.min(1, currentTime / duration),
      ahead: Math.min(1, (currentTime + nextStepSeconds) / duration),
      remainingMs: ((duration - currentTime) / rate) * 1000,
      misses: 0,
      done: false,
    });
  };

  return (
    <video
      ref={videoRef}
      src={v3EventVideoUrl(baseUrl, eventId, token)}
      className="w-full h-full object-contain bg-black"
      muted
      autoPlay
      playsInline
      loop={!onProbe}
      aria-label={name}
      onTimeUpdate={reportProgress}
      onEnded={() => onProbe?.(DONE)}
      // A recording that won't play (a codec the browser lacks, a missing
      // file) ends its Sequence turn, so the run moves on.
      onError={() => onProbe?.(DONE)}
      data-testid="v3-event-hover-video"
    >
      <track kind="captions" />
    </video>
  );
}
