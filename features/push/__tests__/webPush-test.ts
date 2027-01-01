import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  needsHomeScreenInstall,
  PUSH_STORAGE_KEY,
  removePushSubscription,
  subscribeToPushNavigation,
  syncPushSubscription,
} from '@/features/push/lib/webPush/index.web';
import { supabase } from '@/core/supabase/client';
import { env } from '@/shared/config/env';
import { isKnownOffline } from '@/shared/lib/connectivity';
import { callsOf, createBuilder } from '@/test/supabaseMock';

jest.mock('@/core/supabase/client', () => ({
  supabase: { from: jest.fn(), auth: { getSession: jest.fn() } },
}));
jest.mock('@/shared/config/env', () => ({ env: {} }));
jest.mock('@/shared/lib/connectivity', () => ({ isKnownOffline: jest.fn() }));
jest.mock('@/shared/lib/logger', () => ({ logger: { warn: jest.fn() } }));

// base64url of the bytes 1, 2, 3 and 4, 5, 6.
const KEY = 'AQID';
const NEW_KEY = 'BAUG';

const g = globalThis as any;
const saved = { window: g.window, Notification: g.Notification };
const savedNavigator = new Map(
  ['serviceWorker', 'userAgent', 'platform', 'maxTouchPoints', 'standalone'].map((name) => [
    name,
    Object.getOwnPropertyDescriptor(g.navigator, name),
  ])
);
const setNavigator = (name: string, value: unknown) =>
  Object.defineProperty(g.navigator, name, { configurable: true, value });

/** A browser push manager holding at most one subscription. */
let current: any = null;
let created = 0;
const pushManager = {
  getSubscription: jest.fn(async () => current),
  subscribe: jest.fn(async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
    const endpoint = `https://fcm.googleapis.com/${++created}`;
    current = {
      endpoint,
      options: { applicationServerKey: applicationServerKey.buffer },
      toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
      unsubscribe: jest.fn(async () => {
        current = null;
        return true;
      }),
    };
    return current;
  }),
};
const registration = { pushManager };

const builders: any[] = [];
let upsertError: { code: string } | null = null;
const from = supabase.from as jest.Mock;
const getSession = supabase.auth.getSession as jest.Mock;
const upserts = () => builders.flatMap((b) => callsOf(b, 'upsert').map((args) => args[0]));
const deleted = () =>
  builders.filter((b) => callsOf(b, 'delete').length).map((b) => callsOf(b, 'eq')[0][1]);

const signIn = (id: string | null) =>
  getSession.mockResolvedValue({ data: { session: id ? { user: { id } } : null } });
const sync = (userId: string | null, options: { enabled?: boolean; sound?: boolean } = {}) =>
  syncPushSubscription({ userId, enabled: true, sound: true, ...options });
const owner = async () => JSON.parse((await AsyncStorage.getItem(PUSH_STORAGE_KEY)) ?? 'null');

beforeEach(async () => {
  jest.clearAllMocks();
  // Forgets what the module remembers from the previous test.
  env.vapidPublicKey = KEY;
  g.window = { Notification: {}, PushManager: {} };
  g.Notification = { permission: 'granted' };
  setNavigator('serviceWorker', {
    ready: Promise.resolve(registration),
    getRegistration: async () => registration,
  });
  signIn(null);
  await sync(null);
  await AsyncStorage.clear();
  current = null;
  created = 0;
  builders.length = 0;
  upsertError = null;
  jest.clearAllMocks();
  (isKnownOffline as jest.Mock).mockReturnValue(false);
  from.mockImplementation(() => {
    const builder = createBuilder();
    const upsert = builder.upsert;
    // Only the first upsert fails.
    const wrapped: any = new Proxy(builder, {
      get(target, prop) {
        if (prop === 'upsert') {
          return (...args: unknown[]) => {
            upsert(...args);
            const error = upsertError;
            upsertError = null;
            return Promise.resolve({ error });
          };
        }
        return target[prop as string];
      },
    });
    builders.push(wrapped);
    return wrapped;
  });
  signIn('u1');
});

afterAll(() => {
  g.window = saved.window;
  g.Notification = saved.Notification;
  for (const [name, descriptor] of savedNavigator) {
    if (descriptor) Object.defineProperty(g.navigator, name, descriptor);
    else delete g.navigator[name];
  }
});

describe('subscribe and re-sync', () => {
  it('subscribes and stores the device row', async () => {
    await sync('u1');
    expect(upserts()).toEqual([
      expect.objectContaining({
        user_id: 'u1',
        endpoint: 'https://fcm.googleapis.com/1',
        p256dh: 'p',
        auth: 'a',
        pomodoro_enabled: true,
        sound: true,
        timezone: expect.any(String),
      }),
    ]);
    expect(await owner()).toEqual({
      userId: 'u1',
      vapidKey: KEY,
      endpoint: 'https://fcm.googleapis.com/1',
    });
  });

  it('writes again only when something changed', async () => {
    await sync('u1');
    await sync('u1');
    expect(upserts()).toHaveLength(1);
    await sync('u1', { sound: false });
    await sync('u1', { enabled: false, sound: false });
    expect(upserts().map((row) => [row.pomodoro_enabled, row.sound])).toEqual([
      [true, true],
      [true, false],
      [false, false],
    ]);
    expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['notifications are turned off', () => {}, { enabled: false }],
    ['permission was not granted', () => (g.Notification.permission = 'default'), {}],
    ['there is no session yet', () => signIn(null), {}],
  ])('does not subscribe when %s', async (_name, arrange, options) => {
    arrange();
    await sync('u1', options);
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(upserts()).toEqual([]);
  });

  it('replaces the subscription when the VAPID key changes, and removes the old row', async () => {
    await sync('u1');
    env.vapidPublicKey = NEW_KEY;
    await sync('u1');
    expect(current.endpoint).toBe('https://fcm.googleapis.com/2');
    expect(deleted()).toEqual(['https://fcm.googleapis.com/1']);
    expect((await owner()).vapidKey).toBe(NEW_KEY);
  });

  it('uploads a subscription the browser rotated, and removes the old row', async () => {
    await sync('u1');
    await pushManager.subscribe({ applicationServerKey: new Uint8Array([1, 2, 3]) });
    await sync('u1');
    expect(upserts().at(-1).endpoint).toBe('https://fcm.googleapis.com/2');
    expect(deleted()).toEqual(['https://fcm.googleapis.com/1']);
  });
});

describe('logout and account switch', () => {
  it('deletes the server row, then unsubscribes', async () => {
    await sync('u1');
    const { unsubscribe } = current;
    await removePushSubscription('u1');
    expect(deleted()).toEqual(['https://fcm.googleapis.com/1']);
    expect(unsubscribe).toHaveBeenCalled();
    expect(await owner()).toBeNull();
    // A sync still queued for the account that is leaving must not bring it back.
    await sync('u1');
    expect(current).toBeNull();
  });

  it('still unsubscribes when offline or when the delete fails', async () => {
    await sync('u1');
    (isKnownOffline as jest.Mock).mockReturnValue(true);
    await removePushSubscription('u1');
    expect(deleted()).toEqual([]);
    expect(current).toBeNull();

    await sync(null);
    await sync('u1');
    (isKnownOffline as jest.Mock).mockReturnValue(false);
    from.mockImplementation(() => {
      throw new Error('network');
    });
    await expect(removePushSubscription('u1')).resolves.toBeUndefined();
    expect(current).toBeNull();
  });

  it('does not block logout when the browser never answers', async () => {
    await sync('u1');
    current.unsubscribe = () => new Promise(() => {});
    jest.useFakeTimers();
    try {
      const done = removePushSubscription('u1');
      await jest.advanceTimersByTimeAsync(5000);
      await expect(done).resolves.toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('unsubscribes when the session ended without a logout', async () => {
    await sync('u1');
    await sync(null);
    expect(current).toBeNull();
    expect(await owner()).toBeNull();
  });

  it('gives another account a new subscription', async () => {
    await sync('u1');
    signIn('u2');
    await sync('u2');
    expect(upserts().at(-1)).toEqual(
      expect.objectContaining({ user_id: 'u2', endpoint: 'https://fcm.googleapis.com/2' })
    );
  });

  it('never keeps a subscription of unknown owner', async () => {
    await sync('u1');
    await AsyncStorage.clear();
    await sync('u1');
    expect(current.endpoint).toBe('https://fcm.googleapis.com/2');
  });

  it('replaces an endpoint the server says belongs to someone else', async () => {
    upsertError = { code: '42501' };
    await sync('u1');
    expect(upserts().map((row) => row.endpoint)).toEqual([
      'https://fcm.googleapis.com/1',
      'https://fcm.googleapis.com/2',
    ]);
  });
});

describe('when push is not available', () => {
  it('does nothing without a VAPID public key', async () => {
    env.vapidPublicKey = undefined;
    await sync('u1');
    await removePushSubscription('u1');
    expect(pushManager.getSubscription).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(getSession).not.toHaveBeenCalled();
  });

  it('does nothing in a browser without PushManager', async () => {
    g.window = { Notification: {} };
    await sync('u1');
    await removePushSubscription('u1');
    expect(pushManager.getSubscription).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it('does not hang without a service worker (localhost)', async () => {
    jest.useFakeTimers();
    try {
      setNavigator('serviceWorker', {
        ready: new Promise(() => {}),
        getRegistration: async () => undefined,
      });
      const done = sync('u1');
      await jest.advanceTimersByTimeAsync(11_000);
      await done;
      await removePushSubscription('u1');
      expect(from).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});

it('passes on the path of a tapped notification', () => {
  let listener: ((event: unknown) => void) | undefined;
  setNavigator('serviceWorker', {
    addEventListener: (_type: string, cb: (event: unknown) => void) => (listener = cb),
    removeEventListener: jest.fn(),
  });
  const onNavigate = jest.fn();
  subscribeToPushNavigation(onNavigate);
  listener!({ data: { type: 'flowtodo:navigate', path: '/pomodoro' } });
  listener!({ data: { type: 'other', path: '/x' } });
  expect(onNavigate.mock.calls).toEqual([['/pomodoro']]);
});

it('asks for the Home Screen only in an iOS browser tab', () => {
  g.window = { matchMedia: () => ({ matches: false }) };
  delete g.Notification;
  setNavigator('userAgent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
  expect(needsHomeScreenInstall()).toBe(true);
  setNavigator('standalone', true);
  expect(needsHomeScreenInstall()).toBe(false);
  setNavigator('standalone', false);
  setNavigator('userAgent', 'Mozilla/5.0 (X11; Linux x86_64)');
  setNavigator('platform', 'Linux x86_64');
  expect(needsHomeScreenInstall()).toBe(false);
});
