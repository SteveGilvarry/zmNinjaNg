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
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../../../api/store-gates', () => import('../../../tests/fake-store-gates'));
vi.mock('../../../lib/security/secureStorage', () => import('../../../tests/fake-secure-storage'));

const acquireCalls: Array<{ profileId: string; monitorId: string }> = [];
vi.mock('../../../lib/v3-live-session', () => ({
  // Never settles, so the player stays in its connecting state and no
  // WebRTC or HLS code runs.
  acquireLiveSession: (_client: unknown, profileId: string, monitorId: string) => {
    acquireCalls.push({ profileId, monitorId });
    return new Promise(() => {});
  },
  releaseLiveSession: vi.fn(),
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

function renderPlayer(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={queryClient}>
      <V3LiveMonitorPlayer monitor={monitor} profile={profile} />
    </QueryClientProvider>,
  );
}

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
