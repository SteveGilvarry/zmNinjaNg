import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  registerToken,
  updateNotification,
  deleteNotification,
  checkNotificationsApiSupport,
} from '../notifications';
import type { ApiClient } from '../client';

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockPut = vi.fn();
const mockDelete = vi.fn();
const mockClient = {
  get: mockGet,
  postForm: mockPost,
  putForm: mockPut,
  delete: mockDelete,
} as unknown as ApiClient;

vi.mock('../../lib/logger', () => ({
  log: { api: vi.fn() },
  LogLevel: { INFO: 'info', ERROR: 'error', DEBUG: 'debug' },
}));

const sampleNotification = {
  Id: 42,
  UserId: 1,
  Token: 'fcm-token-abc',
  Platform: 'ios' as const,
  MonitorList: '1,2,3',
  Interval: 30,
  PushState: 'enabled' as const,
  AppVersion: '0.2.6',
  BadgeCount: 0,
  LastNotifiedAt: null,
  CreatedOn: '2026-01-01 00:00:00',
  UpdatedOn: '2026-01-01 00:00:00',
};

describe('Notifications API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('registerToken', () => {
    it('sends form-encoded data and returns the notification', async () => {
      mockPost.mockResolvedValue({
        data: { notification: { Notification: sampleNotification } },
      });

      const result = await registerToken(mockClient, {
        token: 'fcm-token-abc',
        platform: 'ios',
        monitorList: '1,2,3',
        interval: 30,
        pushState: 'enabled',
        appVersion: '0.2.6',
      });

      expect(mockPost).toHaveBeenCalledWith(
        '/notifications.json',
        expect.any(URLSearchParams)
      );

      const params = mockPost.mock.calls[0][1] as URLSearchParams;
      expect(params.get('Notification[Token]')).toBe('fcm-token-abc');
      expect(params.get('Notification[Platform]')).toBe('ios');
      expect(params.get('Notification[MonitorList]')).toBe('1,2,3');
      expect(params.get('Notification[Interval]')).toBe('30');
      expect(params.get('Notification[PushState]')).toBe('enabled');
      expect(params.get('Notification[AppVersion]')).toBe('0.2.6');

      expect(result).toEqual(sampleNotification);
    });

    it('omits optional fields when not provided', async () => {
      mockPost.mockResolvedValue({
        data: { notification: { Notification: sampleNotification } },
      });

      await registerToken(mockClient, { token: 'tok', platform: 'android' });

      const params = mockPost.mock.calls[0][1] as URLSearchParams;
      expect(params.get('Notification[Token]')).toBe('tok');
      expect(params.get('Notification[Platform]')).toBe('android');
      expect(params.has('Notification[MonitorList]')).toBe(false);
      expect(params.has('Notification[Interval]')).toBe(false);
      expect(params.has('Notification[PushState]')).toBe(false);
      expect(params.has('Notification[AppVersion]')).toBe(false);
    });
  });

  describe('updateNotification', () => {
    it('sends PUT with form-encoded data to the correct endpoint', async () => {
      mockPut.mockResolvedValue({
        data: { notification: { Notification: sampleNotification } },
      });

      const result = await updateNotification(mockClient, 42, {
        monitorList: '4,5',
        interval: 60,
        pushState: 'disabled',
      });

      expect(mockPut).toHaveBeenCalledWith(
        '/notifications/42.json',
        expect.any(URLSearchParams)
      );

      const params = mockPut.mock.calls[0][1] as URLSearchParams;
      expect(params.get('Notification[MonitorList]')).toBe('4,5');
      expect(params.get('Notification[Interval]')).toBe('60');
      expect(params.get('Notification[PushState]')).toBe('disabled');

      expect(result).toEqual(sampleNotification);
    });

    it('only includes fields that are provided', async () => {
      mockPut.mockResolvedValue({
        data: { notification: { Notification: sampleNotification } },
      });

      await updateNotification(mockClient, 42, { pushState: 'enabled' });

      const params = mockPut.mock.calls[0][1] as URLSearchParams;
      expect(params.has('Notification[MonitorList]')).toBe(false);
      expect(params.has('Notification[Interval]')).toBe(false);
      expect(params.get('Notification[PushState]')).toBe('enabled');
    });
  });

  describe('deleteNotification', () => {
    it('calls DELETE on the correct endpoint', async () => {
      mockDelete.mockResolvedValue({});

      await deleteNotification(mockClient, 42);

      expect(mockDelete).toHaveBeenCalledWith('/notifications/42.json');
    });
  });

  describe('checkNotificationsApiSupport', () => {
    it('returns true when the endpoint responds successfully', async () => {
      mockGet.mockResolvedValue({ data: { notifications: [] } });

      const supported = await checkNotificationsApiSupport(mockClient);

      expect(mockGet).toHaveBeenCalledWith('/notifications.json');
      expect(supported).toBe(true);
    });

    it('returns false on a 404 response (error.response.status)', async () => {
      mockGet.mockRejectedValue({ response: { status: 404 } });

      const supported = await checkNotificationsApiSupport(mockClient);
      expect(supported).toBe(false);
    });

    it('returns false on a 404 response (error.status)', async () => {
      mockGet.mockRejectedValue({ status: 404 });

      const supported = await checkNotificationsApiSupport(mockClient);
      expect(supported).toBe(false);
    });

    it('re-throws non-404 errors', async () => {
      const serverError = { response: { status: 500 }, message: 'Internal Server Error' };
      mockGet.mockRejectedValue(serverError);

      await expect(checkNotificationsApiSupport(mockClient)).rejects.toEqual(serverError);
    });
  });
});

/**
 * registerToken read `resp.data.notification.Notification` off a bare cast, so
 * a ZoneMinder without the endpoint or a proxy answering 200 with HTML threw
 * "Cannot read properties of undefined" from a property access. That lands in
 * the log-only catch in services/pushNotifications.ts, which is why direct
 * push could fail silently while the UI said active.
 */
describe('registerToken fails diagnosably on a response that is not a registration', () => {
  const badBodies = [
    ['a proxy HTML error page', '<html><body>502 Bad Gateway</body></html>'],
    ['a server without the notifications endpoint', { success: false }],
    ['an envelope with no Notification', { notification: {} }],
  ] as const;

  for (const [name, data] of badBodies) {
    it(`rejects ${name} without a TypeError`, async () => {
      mockPost.mockResolvedValueOnce({ data, status: 200, statusText: 'OK', headers: {} });
      const thrown = await registerToken(mockClient, {
        token: 'tok',
        platform: 'ios',
      }).catch((e: unknown) => e);

      expect(thrown).toBeInstanceOf(Error);
      // The old bare cast produced exactly this, from reading .Notification
      // off undefined. A validation error names the endpoint instead.
      expect((thrown as Error).message).not.toMatch(/Cannot read propert/i);
    });
  }
});

/**
 * zm-api serves ZoneMinder's push registrations at /api/v3/notifications as
 * flat JSON. A v3 client sent the CakePHP form to /notifications.json, which
 * zm-api does not route, so a v3 profile could never register for push.
 */
describe('notifications on a zm-api (v3) client', () => {
  const row = {
    id: 7, user_id: 1, token: 'fcm-token-abc', platform: 'ios', monitor_list: '1,2', interval: 60,
    push_state: 'enabled', app_version: '2.10.0', badge_count: 0, last_notified_at: null,
    created_on: '2026-12-06T00:00:00Z', updated_on: '2026-12-06T00:00:00Z',
  };
  const v3 = () => {
    const calls = {
      get: vi.fn().mockResolvedValue({ data: [] }),
      post: vi.fn().mockResolvedValue({ data: row }),
      patch: vi.fn().mockResolvedValue({ data: { ...row, badge_count: 3 } }),
      delete: vi.fn().mockResolvedValue({ data: null }),
    };
    return { client: { backend: 'zmapi-v3', ...calls } as unknown as ApiClient, ...calls };
  };

  it('registers a token as JSON and returns the row in the app\'s shape', async () => {
    const { client, post } = v3();

    const result = await registerToken(client, {
      token: 'fcm-token-abc', platform: 'ios', monitorList: '1,2', interval: 60,
      pushState: 'enabled', appVersion: '2.10.0', profile: 'Home',
    });

    expect(post.mock.calls[0]).toEqual(['/api/v3/notifications', {
      token: 'fcm-token-abc', platform: 'ios', monitor_list: '1,2', interval: 60,
      push_state: 'enabled', app_version: '2.10.0', profile: 'Home',
    }]);
    expect(result).toMatchObject({ Id: 7, Token: 'fcm-token-abc', Platform: 'ios', MonitorList: '1,2', PushState: 'enabled' });
  });

  it('updates only the fields given', async () => {
    const { client, patch } = v3();

    const result = await updateNotification(client, 7, { badgeCount: 3 });

    expect(patch.mock.calls[0]).toEqual(['/api/v3/notifications/7', { badge_count: 3 }]);
    expect(result.BadgeCount).toBe(3);
  });

  it('deletes a registration', async () => {
    const { client, delete: del } = v3();

    await deleteNotification(client, 7);

    expect(del.mock.calls[0][0]).toBe('/api/v3/notifications/7');
  });

  it('checks support against the v3 route', async () => {
    const { client, get } = v3();

    await expect(checkNotificationsApiSupport(client)).resolves.toBe(true);
    expect(get.mock.calls[0][0]).toBe('/api/v3/notifications');
  });
});
