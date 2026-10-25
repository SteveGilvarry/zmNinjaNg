/**
 * Backend detection: what the probe answers, and what a session does with it.
 *
 * The probe is the only thing that decides whether a profile speaks legacy
 * CakePHP or zm-api v3, and every request path downstream branches on that
 * answer, so both the answer and the "unknown profile starts legacy and gets
 * corrected" sequence are pinned here.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asProfileId, type BackendKind, type Profile, type ProfileId } from '../../api/types';
import { V3_HEALTH_CHECK_PATH } from '../../lib/zm/zm-constants';

const get = vi.fn();

vi.mock('../../api/store-gates', () => ({
  createStoreApiClient: vi.fn(
    (baseURL: string, _reLogin?: () => Promise<boolean>, profileId?: string, backend?: BackendKind) => ({
      __tag: `client:${profileId}:${baseURL}`,
      backend: backend ?? 'legacy',
      get,
    }),
  ),
  resetAuthGates: vi.fn(),
}));

vi.mock('../../api/server', () => ({ getServers: vi.fn(async () => []) }));

vi.mock('../../lib/logger', () => ({
  log: { profileService: vi.fn() },
  LogLevel: { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3, NONE: 4 },
}));

import { probeBackendKind } from '../backend-probe';
import { registerSessionsGate, getSession, hasSession, dropSession, dropAllSessions } from '../sessions';

/** Let the fire-and-forget probe and its follow-up settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

describe('probeBackendKind', () => {
  beforeEach(() => {
    get.mockReset();
  });

  it('reports v3 when the server answers the v3 health check', async () => {
    get.mockResolvedValue({ data: { status: 'ok' } });

    await expect(probeBackendKind('https://api.example')).resolves.toBe('zmapi-v3');
    expect(get).toHaveBeenCalledWith(V3_HEALTH_CHECK_PATH, expect.anything());
  });

  it('reports legacy when the health check route does not exist', async () => {
    get.mockRejectedValue({ status: 404 });

    await expect(probeBackendKind('https://api.example')).resolves.toBe('legacy');
  });

  it('reports no answer, not legacy, when the server is unreachable', async () => {
    // Saved on the profile, a wrong "legacy" sends CakePHP paths to zm-api and
    // every request 404s until the profile is re-added.
    get.mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(probeBackendKind('https://api.example')).resolves.toBeUndefined();
  });

  it.each([500, 502, 503, 408, 429])('reports no answer when the server replies %i', async (status) => {
    // A busy or restarting zm-api is still zm-api.
    get.mockRejectedValue({ status });

    await expect(probeBackendKind('https://api.example')).resolves.toBeUndefined();
  });

  it('sends the probe unauthenticated, since health_check runs before any login', async () => {
    get.mockResolvedValue({ data: {} });

    await probeBackendKind('https://api.example');

    const [, config] = get.mock.calls[0];
    expect(config.headers['Skip-Auth']).toBe('true');
  });
});

describe('session backend detection', () => {
  const id = asProfileId('profile-a');
  let profiles: Map<ProfileId, Profile>;

  function makeProfile(overrides: Partial<Profile> = {}): Profile {
    return {
      id,
      name: 'a',
      portalUrl: 'https://portal.example',
      apiUrl: 'https://api.example',
      cgiUrl: '',
      isDefault: false,
      createdAt: 0,
      ...overrides,
    };
  }

  beforeEach(() => {
    get.mockReset();
    dropAllSessions();
    profiles = new Map([[id, makeProfile()]]);
    registerSessionsGate({
      getProfile: (pid) => profiles.get(pid),
      getCurrentProfileId: () => id,
      reLoginFor: () => async () => true,
      setProfileBackend: (pid, backend) => {
        const p = profiles.get(pid);
        if (p) profiles.set(pid, { ...p, backend });
      },
    });
  });

  it('uses the stored backend without probing again', async () => {
    // Legacy, so this also pins that an explicit opt-out survives the v3 default.
    profiles.set(id, makeProfile({ backend: 'legacy' }));

    const session = getSession(id);

    expect(session.backend).toBe('legacy');
    expect(session.client.backend).toBe('legacy');
    await flush();
    // A profile that already knows its backend must not spend a request
    // rediscovering it on every session build.
    expect(get).not.toHaveBeenCalled();
  });

  it('starts an unprobed profile on the v3 default, then records the probed answer', async () => {
    get.mockResolvedValue({ data: {} });

    // Session is built synchronously, so the first client takes the default.
    expect(getSession(id).backend).toBe('zmapi-v3');

    await flush();

    expect(profiles.get(id)?.backend).toBe('zmapi-v3');
  });

  it('drops the session when the probe contradicts it, so the client is rebuilt', async () => {
    // No v3 health check here, so the server is legacy - the opposite of what
    // the default assumed.
    get.mockRejectedValue({ status: 404 });

    getSession(id);
    expect(hasSession(id)).toBe(true);

    await flush();

    // Evicted, so the next getSession builds a client with legacy auth and
    // routing rather than leaving a v3 client pointed at a CakePHP server.
    expect(hasSession(id)).toBe(false);
    expect(getSession(id).backend).toBe('legacy');
    expect(profiles.get(id)?.backend).toBe('legacy');
  });

  it('keeps the session when the probe agrees with the default', async () => {
    get.mockResolvedValue({ data: {} });

    const session = getSession(id);
    await flush();

    expect(profiles.get(id)?.backend).toBe('zmapi-v3');
    expect(hasSession(id)).toBe(true);
    expect(getSession(id)).toBe(session);
  });

  it('saves nothing and keeps the session when the probe gets no answer', async () => {
    get.mockRejectedValue(new Error('timeout of 10000ms exceeded'));

    const session = getSession(id);
    await flush();

    expect(profiles.get(id)?.backend).toBeUndefined();
    expect(getSession(id)).toBe(session);
  });

  it('probes again on the next session build after a probe got no answer', async () => {
    get.mockRejectedValueOnce(new Error('ECONNREFUSED')).mockResolvedValue({ data: {} });
    getSession(id);
    await flush();

    dropSession(id);
    getSession(id);
    await flush();

    expect(get).toHaveBeenCalledTimes(2);
    expect(profiles.get(id)?.backend).toBe('zmapi-v3');
  });

  it('probes once when the session is rebuilt while a probe is still in flight', async () => {
    // A profile edit (or any dropSession) between the probe firing and
    // resolving would otherwise have the rebuilt session fire a second probe
    // against the same still-unprobed profile.
    let resolveProbe: (value: unknown) => void = () => {};
    get.mockReturnValue(new Promise((resolve) => { resolveProbe = resolve; }));

    getSession(id);
    expect(get).toHaveBeenCalledTimes(1);

    dropSession(id);
    getSession(id);
    expect(get).toHaveBeenCalledTimes(1);

    resolveProbe({ data: {} });
    await flush();

    expect(profiles.get(id)?.backend).toBe('zmapi-v3');
  });
});
