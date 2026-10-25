/**
 * Add-server, end to end against the real stores and a scripted server.
 *
 * Two things the old flow did that a user paid for on every first connect:
 * it logged in twice (discovery logged in to read ZM_PATH_ZMS and threw the
 * token away, then the form logged in again; ZoneMinder's login.json hashes
 * the password server-side at ~0.6s a call), and it slept a fixed second
 * before navigating. Both are asserted here as what the server saw and when
 * the user moved on, not as which function was called.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../api/store-gates', () => import('../../tests/fake-store-gates'));
vi.mock('../../lib/security/secureStorage', () => import('../../tests/fake-secure-storage'));
const navigateSpy = vi.fn();
vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateSpy,
  useSearchParams: () => [new URLSearchParams('returnTo=/monitors')],
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import ProfileForm from '../ProfileForm';
import { seedProfiles, resetProfileFixture, fakeApiClient } from '../../tests/profile-fixture';
import { installDefaultApiClient, resetFakeStoreGates } from '../../tests/fake-store-gates';
import { useProfileStore } from '../../stores/profile';
import { useAuthStore } from '../../stores/auth';

const server = () =>
  fakeApiClient({
    '/host/getVersion.json': { version: '1.36.0', apiversion: '2.0' },
    '/host/login.json': {
      access_token: 'tok', access_token_expires: 3600,
      refresh_token: 'ref', refresh_token_expires: 86400,
      version: '1.36.0', apiversion: '2.0',
    },
    'ZM_PATH_ZMS': { config: { Value: '/zm/cgi-bin/nph-zms' } },
    'ZM_GO2RTC_PATH': { config: { Value: '' } },
    '/servers.json': { servers: [] },
  });

describe('ProfileForm add-server', () => {
  let client: ReturnType<typeof server>;

  beforeEach(() => {
    seedProfiles([], { current: null });
    client = server();
    installDefaultApiClient(client);
    navigateSpy.mockClear();
  });
  afterEach(() => {
    resetProfileFixture();
    resetFakeStoreGates();
  });

  it('logs in once, saves the profile, and moves on without a pause', async () => {
    const user = userEvent.setup();
    render(<ProfileForm />);

    await user.clear(screen.getByTestId('setup-portal-url'));
    await user.type(screen.getByTestId('setup-portal-url'), 'http://zm.example.com');
    await user.type(screen.getByTestId('setup-username'), 'admin');
    await user.type(screen.getByTestId('setup-password'), 'pw');
    await user.click(screen.getByTestId('connect-button'));

    // The destination page is the confirmation; no fixed sleep in between.
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith('/monitors'), { timeout: 900 });

    const logins = client.calls.filter((c) => c.method === 'POST' && c.url.includes('/host/login.json'));
    expect(logins).toHaveLength(1);

    const profile = useProfileStore.getState().profiles[0];
    expect(profile?.cgiUrl).toBe('http://zm.example.com/zm/cgi-bin/nph-zms');
    expect(useAuthStore.getState().slices[profile.id]?.accessToken).toBe('tok');
  });

  it('adds a zm-api server from its address and saves it as a logged-in v3 profile', async () => {
    // zm-api answers none of the CakePHP paths, only its own. Before discovery
    // knew about it, the only way in was typing the address into both manual
    // URL fields.
    const v3 = Object.assign(
      fakeApiClient({
        '/api/v3/server/health_check': {},
        '/api/v3/auth/login': {
          token_type: 'Bearer', access_token: 'v3-tok', refresh_token: 'v3-ref', expire_in: 3600,
        },
      }),
      { backend: 'zmapi-v3' },
    );
    installDefaultApiClient(v3);
    const user = userEvent.setup();
    render(<ProfileForm />);

    await user.clear(screen.getByTestId('setup-portal-url'));
    await user.type(screen.getByTestId('setup-portal-url'), 'http://zm.example.com:8080');
    await user.type(screen.getByTestId('setup-username'), 'admin');
    await user.type(screen.getByTestId('setup-password'), 'pw');
    await user.click(screen.getByTestId('connect-button'));

    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith('/monitors'));
    const profile = useProfileStore.getState().profiles[0];
    expect(profile).toMatchObject({ backend: 'zmapi-v3', apiUrl: 'http://zm.example.com:8080' });
    expect(useAuthStore.getState().slices[profile.id]?.accessToken).toBe('v3-tok');
  });
});
