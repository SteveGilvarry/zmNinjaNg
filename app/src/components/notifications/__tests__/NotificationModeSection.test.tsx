/**
 * The mode picker offers the Event Server only where one can exist. zm-api
 * ships none, so a v3 profile sees direct mode alone.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { NotificationModeSection } from '../NotificationModeSection';
import { useNotificationStore } from '../../../stores/notifications';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function renderSection(eventServerAvailable: boolean) {
  const settings = { ...useNotificationStore.getState().getProfileSettings('p'), notificationMode: 'direct' as const };
  return render(
    <NotificationModeSection
      settings={settings}
      directModeAvailable
      eventServerAvailable={eventServerAvailable}
      profileId="p"
      onModeChange={vi.fn()}
      onUpdateSettings={vi.fn()}
      onPollingIntervalRestart={vi.fn()}
    />,
  );
}

afterEach(cleanup);

describe('NotificationModeSection', () => {
  it('offers both modes where an Event Server can exist', () => {
    renderSection(true);

    expect(screen.getByTestId('notification-mode-es')).toBeTruthy();
    expect(screen.getByTestId('notification-mode-direct')).toBeTruthy();
  });

  it('offers only direct mode on a zm-api profile', () => {
    renderSection(false);

    expect(screen.queryByTestId('notification-mode-es')).toBeNull();
    expect(screen.getByTestId('notification-mode-direct')).toBeTruthy();
  });
});
