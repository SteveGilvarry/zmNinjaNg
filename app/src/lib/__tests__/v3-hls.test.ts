/**
 * Which HLS player a v3 stream uses.
 *
 * hls.js downloads the playlist and segments with XHR from inside the page,
 * which the browser CORS-checks against the page's origin. In the iOS app that
 * origin is capacitor://localhost, which zm-api does not allow, so hls.js
 * fails there while WKWebView's built-in player, which is not CORS-checked,
 * plays the same stream. zm-api signs each segment URL in the playlist, so the
 * built-in player needs the token only on the playlist URL.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import Hls from 'hls.js';
import { Capacitor } from '@capacitor/core';
import { prefersNativeHls } from '../v3-hls';

function video(canPlayHls: boolean): HTMLVideoElement {
  const v = document.createElement('video');
  vi.spyOn(v, 'canPlayType').mockImplementation((type) =>
    canPlayHls && type === 'application/vnd.apple.mpegurl' ? 'maybe' : '',
  );
  return v;
}

function onPlatform(platform: 'ios' | 'android' | 'web') {
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue(platform);
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(platform !== 'web');
}

describe('prefersNativeHls', () => {
  afterEach(() => vi.restoreAllMocks());

  it('uses the built-in player in the iOS app even though hls.js is supported', () => {
    onPlatform('ios');
    vi.spyOn(Hls, 'isSupported').mockReturnValue(true);

    expect(prefersNativeHls(video(true))).toBe(true);
  });

  it('keeps hls.js in a browser that supports it, where it can send the token as a header', () => {
    onPlatform('web');
    vi.spyOn(Hls, 'isSupported').mockReturnValue(true);

    expect(prefersNativeHls(video(true))).toBe(false);
  });

  it('uses the built-in player in a browser without hls.js support', () => {
    onPlatform('web');
    vi.spyOn(Hls, 'isSupported').mockReturnValue(false);

    expect(prefersNativeHls(video(true))).toBe(true);
  });

  it('never picks a built-in player that cannot play HLS', () => {
    onPlatform('ios');
    vi.spyOn(Hls, 'isSupported').mockReturnValue(true);

    expect(prefersNativeHls(video(false))).toBe(false);
  });
});
