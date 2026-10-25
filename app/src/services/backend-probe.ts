/**
 * Backend detection.
 *
 * A profile talks to either the classic CakePHP API ('legacy') or the Rust
 * zm-api shipping as ZoneMinder API v3 ('zmapi-v3'). The two speak different
 * auth (query token vs JWT Bearer), different paths, and different streaming
 * stacks, so every request path needs to know which one it is talking to.
 *
 * Rather than ask the user, we probe: v3 exposes an unauthenticated
 * /api/v3/server/health_check that legacy servers do not have. A 2xx means v3;
 * a 4xx such as 404 means legacy. A failure that says nothing about the route -
 * connection refused, a timeout, a 5xx, 408 or 429 - is no answer at all. The
 * answer is cached on the profile record (Profile.backend), so a server is
 * probed once and every later session builds its client synchronously from the
 * stored value. That is why no answer must not become "legacy": saved, it sends
 * CakePHP paths to a zm-api server that was only busy, and every request 404s
 * until the profile is re-added.
 *
 * The probe deliberately builds its own client instead of going through the
 * session registry: the registry needs the backend kind to build a session, so
 * using a session here would be circular. This is the same sanctioned pre-save
 * probe path ProfileForm uses (see the Sessions contract in AGENTS.project.md).
 */

import { createStoreApiClient } from '../api/store-gates';
import type { HttpError } from '../lib/http';
import { PROBE_PROFILE_ID, type BackendKind } from '../api/types';
import { log, LogLevel } from '../lib/logger';
import { V3_HEALTH_CHECK_PATH } from '../lib/zm/zm-constants';

/** 4xx replies that say "try later", not "no such route". */
const INCONCLUSIVE_CLIENT_STATUSES = new Set([408, 429]);

/** True when the status proves the health-check route does not exist here. */
function provesNoV3(status: number | undefined): boolean {
  return status !== undefined && status >= 400 && status < 500 && !INCONCLUSIVE_CLIENT_STATUSES.has(status);
}

/**
 * Ask a server which backend it is.
 *
 * Never throws. Resolves undefined when the server gave no definite answer;
 * the caller should leave the backend unsettled and ask again later.
 */
export async function probeBackendKind(baseUrl: string): Promise<BackendKind | undefined> {
  try {
    const client = createStoreApiClient(baseUrl, undefined, PROBE_PROFILE_ID, 'zmapi-v3');
    await client.get(V3_HEALTH_CHECK_PATH, {
      intent: 'Probe for zm-api v3',
      headers: { 'Skip-Auth': 'true' },
      
      // A legacy server has no such route; that 404 is the answer, not an error.
      expectedStatuses: [404],
    });
    log.profileService('Backend probe found zm-api v3', LogLevel.INFO, { baseUrl });
    return 'zmapi-v3';
  } catch (error) {
    if (provesNoV3((error as HttpError | undefined)?.status)) {
      log.profileService('Backend probe found no zm-api v3; legacy', LogLevel.DEBUG, { baseUrl, error });
      return 'legacy';
    }
    log.profileService('Backend probe got no answer; leaving backend unsettled', LogLevel.WARN, {
      baseUrl,
      error,
    });
    return undefined;
  }
}
