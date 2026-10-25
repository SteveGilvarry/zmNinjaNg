/**
 * Choosing between hls.js and the platform's built-in HLS player for zm-api
 * (v3) streams, live and recorded.
 *
 * hls.js downloads with XHR from inside the page, so the browser CORS-checks
 * every request against the page's origin. In the iOS app that origin is
 * capacitor://localhost, which zm-api's allowlist does not include, so hls.js
 * fails there. WKWebView's built-in player is not CORS-checked, and zm-api
 * signs each segment URL in its playlists, so the token on the playlist URL is
 * all it needs. Elsewhere hls.js stays the first choice: it sends the token as
 * a header and gives the app its error events.
 */

import Hls from 'hls.js';
import { Platform } from './platform';

const HLS_MIME_TYPE = 'application/vnd.apple.mpegurl';

/** True when `video` should play the playlist itself rather than through hls.js. */
export function prefersNativeHls(video: HTMLVideoElement): boolean {
  if (!video.canPlayType(HLS_MIME_TYPE)) return false;
  return Platform.isIOS || !Hls.isSupported();
}
