/**
 * The v3 live player's stream-permission gate.
 *
 * Mirrors the legacy player's behaviour (LiveMonitorPlayer.test.tsx): a denied
 * stream explains itself rather than showing a tile that can never load, and
 * an unknown permission never withholds video. v3 is the backend where this
 * actually bites, because /api/v3/me reports Stream for every account - on
 * legacy the column is usually unknown and the gate stays open.
 *
 * The real permission and stream hooks run. The account comes from a fake
 * /api/v3/me response, and the stream boundary is the live-session acquire in
 * lib/v3-live-session: whether it was called is whether a stream was opened.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../../../api/store-gates', () => import('../../../tests/fake-store-gates'));
vi.mock('../../../lib/security/secureStorage', () => import('../../../tests/fake-secure-storage'));

const acquireCalls: Array<{ profileId: string; monitorId: string }> = [];
// By default the start never settles, so the player stays in its connecting
// state and no WebRTC or HLS code runs. The WebRTC tests swap in a session.
const neverStarts = () => new Promise<never>(() => {});
let startSession: () => Promise<unknown> = neverStarts;
vi.mock('../../../lib/v3-live-session', () => ({
  acquireLiveSession: (_client: unknown, profileId: string, monitorId: string) => {
    acquireCalls.push({ profileId, monitorId });
    return startSession();
  },
  releaseLiveSession: vi.fn(),
  forgetLiveSessionStart: vi.fn(),
}));

interface WebRTCCallbacks { onTrack?: () => void; onError?: (e: Error) => void }
const connections: WebRTCCallbacks[] = [];
vi.mock('../../../lib/v3-webrtc', () => ({
  connectV3WebRTC: (_url: string, _video: unknown, callbacks: WebRTCCallbacks) => {
    connections.push(callbacks);
    return { close: vi.fn() };
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key }),
}));

import { V3LiveMonitorPlayer } from '../V3LiveMonitorPlayer';
import type { Monitor } from '../../../api/types';
import { seedProfiles, resetProfileFixture, makeProfile, fakeApiClient } from '../../../tests/profile-fixture';
import { installApiClient, resetFakeStoreGates } from '../../../tests/fake-store-gates';

const monitor = { Id: '3', Name: 'Front Door', Width: '1920', Height: '1080' } as unknown as Monitor;

const profile = makeProfile('p1', {
  backend: 'zmapi-v3',
  username: 'viewer',
  portalUrl: 'https://api.example',
  apiUrl: 'https://api.example',
  cgiUrl: '',
});

/** A v3 client whose /me reports `stream`, or fails when stream is undefined. */
function installAccount(stream: string | undefined) {
  const routes: Record<string, unknown> = stream === undefined
    ? {}
    : { '/api/v3/me': { user: { id: 2, username: 'viewer', system: 'None', monitors: 'View', stream } } };
  installApiClient(profile.id, Object.assign(fakeApiClient(routes), { backend: 'zmapi-v3' }));
}

type PlayerProps = Partial<React.ComponentProps<typeof V3LiveMonitorPlayer>>;

function renderPlayer(
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  props: PlayerProps = { forceViewMode: 'streaming' },
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <V3LiveMonitorPlayer monitor={monitor} profile={profile} {...props} />
    </QueryClientProvider>,
  );
}

const freshClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('V3LiveMonitorPlayer stream permission', () => {
  beforeEach(() => {
    acquireCalls.length = 0;
  });

  afterEach(() => {
    resetProfileFixture();
    resetFakeStoreGates();
  });

  it('explains the refusal instead of showing a tile that can never load', async () => {
    installAccount('None');
    seedProfiles([profile]);

    renderPlayer();

    expect(await screen.findByText('monitors.stream_permission_denied')).toBeVisible();
    expect(screen.queryByTestId('v3-live-video')).not.toBeInTheDocument();
  });

  it('does not open a live session the server will refuse, once the refusal is known', async () => {
    // The first tile starts before /me answers, since unknown stays
    // optimistic. Permissions are cached for the session, so every tile after
    // that knows the answer at mount and must not open a session at all.
    installAccount('None');
    seedProfiles([profile]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderPlayer(queryClient);
    await screen.findByText('monitors.stream_permission_denied');
    first.unmount();
    acquireCalls.length = 0;

    renderPlayer(queryClient);

    expect(screen.getByText('monitors.stream_permission_denied')).toBeVisible();
    expect(acquireCalls).toEqual([]);
  });

  it('streams normally when the account may stream', async () => {
    installAccount('View');
    seedProfiles([profile]);

    renderPlayer();

    await waitFor(() => expect(acquireCalls).toEqual([{ profileId: 'p1', monitorId: '3' }]));
    expect(screen.getByTestId('v3-live-video')).toHaveAttribute('data-stream-status', 'connecting');
    expect(screen.queryByText('monitors.stream_permission_denied')).not.toBeInTheDocument();
  });

  it('streams while the permission is still unknown', async () => {
    // Unknown must never withhold video: an account that can stream would lose
    // it for no reason. A failed /me leaves the permission unknown.
    installAccount(undefined);
    seedProfiles([profile]);

    renderPlayer();

    await waitFor(() => expect(acquireCalls).toEqual([{ profileId: 'p1', monitorId: '3' }]));
    expect(screen.queryByText('monitors.stream_permission_denied')).not.toBeInTheDocument();
  });
});

describe('V3LiveMonitorPlayer view mode and pause', () => {
  beforeEach(() => {
    acquireCalls.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
    resetProfileFixture();
    resetFakeStoreGates();
  });

  const snapshotSrc = () => screen.getByTestId('v3-snapshot-image').getAttribute('src') ?? '';

  it('shows a still from the snapshot endpoint in Snapshot mode and opens no live session', async () => {
    // Snapshot is the default Streaming Mode, so a Monitors page full of cards
    // must not open one live session per card.
    installAccount('View');
    seedProfiles([profile]);

    renderPlayer(freshClient(), {});

    const src = new URL((await screen.findByTestId('v3-snapshot-image')).getAttribute('src')!);
    expect(src.origin + src.pathname).toBe('https://api.example/api/v3/monitors/3/snapshot');
    expect(src.searchParams.get('token')).toBe('access-p1');
    expect(acquireCalls).toEqual([]);
  });

  it('refreshes the still at the snapshot interval once the last one has loaded', async () => {
    installAccount('View');
    seedProfiles([profile], { settings: { p1: { snapshotRefreshInterval: 2 } } });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    renderPlayer(freshClient(), {});
    const first = (await screen.findByTestId('v3-snapshot-image')).getAttribute('src');

    fireEvent.load(screen.getByTestId('v3-snapshot-image'));
    act(() => { vi.advanceTimersByTime(2000); });

    expect(snapshotSrc()).not.toBe(first);
    expect(new URL(snapshotSrc()).pathname).toBe('/api/v3/monitors/3/snapshot');
  });

  it('does not replace a still that is still loading', async () => {
    // Reassigning a pending <img src> cancels the load, so a slow server would
    // never finish one (the legacy snapshot path learned this in refs #507).
    installAccount('View');
    seedProfiles([profile], { settings: { p1: { snapshotRefreshInterval: 2 } } });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    renderPlayer(freshClient(), {});
    const first = (await screen.findByTestId('v3-snapshot-image')).getAttribute('src');

    act(() => { vi.advanceTimersByTime(4000); });

    expect(snapshotSrc()).toBe(first);
  });

  it('stops refreshing a paused snapshot tile', async () => {
    installAccount('View');
    seedProfiles([profile], { settings: { p1: { snapshotRefreshInterval: 2 } } });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    renderPlayer(freshClient(), { paused: true });
    const first = (await screen.findByTestId('v3-snapshot-image')).getAttribute('src');

    fireEvent.load(screen.getByTestId('v3-snapshot-image'));
    act(() => { vi.advanceTimersByTime(6000); });

    expect(snapshotSrc()).toBe(first);
  });

  it('opens no live session for a paused streaming tile', async () => {
    installAccount('View');
    seedProfiles([profile]);

    renderPlayer(freshClient(), { forceViewMode: 'streaming', paused: true });

    await screen.findByTestId('v3-live-video');
    await act(async () => {});
    expect(acquireCalls).toEqual([]);
  });

  it('streams live when the profile is set to Streaming mode', async () => {
    installAccount('View');
    seedProfiles([profile], { settings: { p1: { viewMode: 'streaming' } } });

    renderPlayer(freshClient(), {});

    await waitFor(() => expect(acquireCalls).toEqual([{ profileId: 'p1', monitorId: '3' }]));
    expect(screen.queryByTestId('v3-snapshot-image')).not.toBeInTheDocument();
  });
});

describe('V3LiveMonitorPlayer when WebRTC drops', () => {
  beforeEach(() => {
    acquireCalls.length = 0;
    connections.length = 0;
    startSession = async () => ({
      monitor_id: 3, status: 'started', hls_playlist: null, webrtc_signaling: '/api/v3/live/3/webrtc/ws',
    });
    // jsdom has no media playback; the player only needs play() to resolve.
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  });

  afterEach(() => {
    startSession = neverStarts;
    vi.restoreAllMocks();
    resetProfileFixture();
    resetFakeStoreGates();
  });

  it('reconnects WebRTC instead of switching to HLS when a stream that was playing drops', async () => {
    // iOS suspends the app in the background and its sockets close. On return
    // every montage tile used to fall back to HLS for good and fail.
    installAccount('View');
    seedProfiles([profile]);
    renderPlayer();
    await waitFor(() => expect(connections).toHaveLength(1));

    act(() => connections[0].onTrack?.());
    act(() => connections[0].onError?.(new Error('Signaling socket closed')));

    await waitFor(() => expect(connections).toHaveLength(2), { timeout: 3000 });
    expect(acquireCalls).toHaveLength(2);
    expect(screen.queryByText('Stream unavailable')).not.toBeInTheDocument();
  });

  it('still falls back to HLS when WebRTC fails before any video arrives', async () => {
    // jsdom can play no HLS either, so the fallback ends at the failure tile.
    installAccount('View');
    seedProfiles([profile]);
    renderPlayer();
    await waitFor(() => expect(connections).toHaveLength(1));

    act(() => connections[0].onError?.(new Error('Signaling socket error')));

    expect(await screen.findByText('Stream unavailable')).toBeVisible();
    expect(connections).toHaveLength(1);
  });
});
