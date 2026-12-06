/**
 * The v3 event player has to take part in Event Detail the way the legacy
 * players do: report the end of the recording, so continuous play can move to
 * the next event, and hold while the frame viewer or the Nearby panel covers
 * it. Real auth store; the video element's play/pause are jsdom stubs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../api/store-gates', () => import('../../../tests/fake-store-gates'));
vi.mock('../../../lib/security/secureStorage', () => import('../../../tests/fake-secure-storage'));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
// The built-in player path: no hls.js instance to fake.
vi.mock('../../../lib/v3-hls', () => ({ prefersNativeHls: () => true }));

import { V3EventPlayer } from '../V3EventPlayer';
import { seedProfiles, resetProfileFixture, makeProfile, asProfileId } from '../../../tests/profile-fixture';
import { resetFakeStoreGates } from '../../../tests/fake-store-gates';

const play = vi.fn().mockResolvedValue(undefined);
const pause = vi.fn();
let paused = true;

function renderPlayer(props: Partial<React.ComponentProps<typeof V3EventPlayer>> = {}) {
  const base = { profileId: asProfileId('v3'), eventId: '42', baseUrl: 'http://v3.test:8080' };
  const view = render(<V3EventPlayer {...base} {...props} />);
  return { ...view, rerenderWith: (next: typeof props) => view.rerender(<V3EventPlayer {...base} {...next} />) };
}

describe('V3EventPlayer', () => {
  beforeEach(() => {
    paused = true;
    play.mockClear().mockImplementation(async () => { paused = false; });
    pause.mockClear().mockImplementation(() => { paused = true; });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => paused);
    seedProfiles([makeProfile('v3', { backend: 'zmapi-v3', apiUrl: 'http://v3.test:8080' })]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetProfileFixture();
    resetFakeStoreGates();
  });

  it('reports the end of the recording, which continuous play advances on', async () => {
    const onEnded = vi.fn();
    renderPlayer({ onEnded });

    fireEvent.ended(screen.getByTestId('v3-event-video'));

    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  it('pauses while covered and resumes afterwards, if it was playing', async () => {
    const { rerenderWith } = renderPlayer({ autoplay: true });
    await waitFor(() => expect(play).toHaveBeenCalledTimes(1));

    rerenderWith({ autoplay: true, suspended: true });
    expect(pause).toHaveBeenCalledTimes(1);

    rerenderWith({ autoplay: true, suspended: false });
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('leaves a recording the user had paused alone when the cover closes', async () => {
    const { rerenderWith } = renderPlayer();
    await waitFor(() => expect(screen.getByTestId('v3-event-video').getAttribute('src')).toContain('/api/v3/events/42/'));

    rerenderWith({ suspended: true });
    rerenderWith({ suspended: false });

    expect(play).not.toHaveBeenCalled();
  });
});
