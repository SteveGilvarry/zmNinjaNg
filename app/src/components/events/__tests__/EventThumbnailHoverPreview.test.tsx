/**
 * EventThumbnailHoverPreview owning-profile wiring (refs #337 Task 2).
 *
 * The ZMS hover-preview stream must be built against the event's OWNING
 * profile, not whichever profile is globally current - the same class of
 * bug the montage tiles and preview popover had (carried debt, Phase 3
 * re-review).
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';

vi.mock('../../../api/store-gates', () => import('../../../tests/fake-store-gates'));
vi.mock('../../../lib/security/secureStorage', () => import('../../../tests/fake-secure-storage'));

import { EventZmsHoverPlayer } from '../EventThumbnailHoverPreview';
import { seedProfiles, resetProfileFixture, makeProfile } from '../../../tests/profile-fixture';
import { resetFakeStoreGates } from '../../../tests/fake-store-gates';

vi.mock('../../../lib/zm/zms-quit', () => ({
  sendDelayedCmdQuit: vi.fn(),
  cancelPendingQuit: vi.fn(() => false),
}));

vi.mock('../../../lib/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/logger')>();
  return { ...actual, log: { ...actual.log, zmsEventPlayer: vi.fn() } };
});

afterEach(() => {
  resetProfileFixture();
  resetFakeStoreGates();
});

describe('EventZmsHoverPlayer owning-profile wiring (refs #337 Task 2)', () => {
  it("streams from profile B's portal when the descriptor carries profileId B", () => {
    seedProfiles(['current-profile', 'profile-b'], { current: 'current-profile' });

    const { container } = render(
      <EventZmsHoverPlayer descriptor={{ eventId: 'e1', monitorId: '3', profileId: 'profile-b' }} />
    );

    const img = container.querySelector('img') as HTMLImageElement;
    expect(img.src).toContain('profile-b.test');
    expect(img.src).not.toContain('current-profile.test');
  });

  it('falls back to the current profile when no profileId is given (single mode, byte-identical)', () => {
    seedProfiles(['current-profile', 'profile-b'], { current: 'current-profile' });

    const { container } = render(
      <EventZmsHoverPlayer descriptor={{ eventId: 'e1', monitorId: '3' }} />
    );

    const img = container.querySelector('img') as HTMLImageElement;
    expect(img.src).toContain('current-profile.test');
  });
});

/**
 * zm-api has no nph-zms, so a v3 event previews as its recorded MP4 in a
 * muted video element, sped up on the element, and reports progress from the
 * element where ZMS playback polled the stream's status.
 */
describe('EventZmsHoverPlayer on a zm-api profile', () => {
  const seedV3 = () =>
    seedProfiles([makeProfile('v3', { backend: 'zmapi-v3', portalUrl: 'http://v3.test:8080', apiUrl: 'http://v3.test:8080' })], {
      settings: { v3: { hoverPreviewPlaybackRate: 4 } as never },
    });
  const videoOf = (container: HTMLElement) => container.querySelector('video') as HTMLVideoElement;
  /** jsdom has no media pipeline: give the element a position and a length. */
  const at = (video: HTMLVideoElement, currentTime: number, duration: number) => {
    Object.defineProperty(video, 'currentTime', { configurable: true, value: currentTime });
    Object.defineProperty(video, 'duration', { configurable: true, value: duration });
  };

  it("plays the event's MP4 from zm-api, muted, looping, at the preview speed", async () => {
    seedV3();

    const { container } = render(<EventZmsHoverPlayer descriptor={{ eventId: '42', monitorId: '3' }} />);

    const video = videoOf(container);
    expect(video.getAttribute('src')).toBe('http://v3.test:8080/api/v3/events/42/video?token=access-v3');
    expect(video.muted).toBe(true);
    expect(video.loop).toBe(true);
    await waitFor(() => expect(video.playbackRate).toBe(4));
    expect(container.querySelector('img')).toBeNull();
  });

  it('reports progress and the end of the recording to Sequence play, which plays it once', () => {
    seedV3();
    const onProbe = vi.fn();
    const { container } = render(<EventZmsHoverPlayer descriptor={{ eventId: '42', monitorId: '3' }} onProbe={onProbe} />);
    const video = videoOf(container);
    expect(video.loop).toBe(false);

    at(video, 20, 40);
    fireEvent.timeUpdate(video);
    expect(onProbe).toHaveBeenLastCalledWith(expect.objectContaining({ fraction: 0.5, remainingMs: 5000, done: false }));

    fireEvent.ended(video);
    expect(onProbe).toHaveBeenLastCalledWith(expect.objectContaining({ fraction: 1, done: true }));
  });

  it('ends a Sequence turn whose recording will not play, so the run moves on', () => {
    seedV3();
    const onProbe = vi.fn();
    const { container } = render(<EventZmsHoverPlayer descriptor={{ eventId: '42', monitorId: '3' }} onProbe={onProbe} />);

    fireEvent.error(videoOf(container));

    expect(onProbe).toHaveBeenLastCalledWith(expect.objectContaining({ done: true }));
  });
});
