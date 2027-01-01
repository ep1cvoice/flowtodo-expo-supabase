// Node built-ins via require: this project has no @types/node.
/* eslint-disable @typescript-eslint/no-require-imports */
import { strings } from '@/shared/lib/strings';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
declare const __dirname: string;

const source = fs.readFileSync(path.join(__dirname, '../../../public/sw.js'), 'utf8');
const ORIGIN = 'https://app.test';

class FakeRequest {
  constructor(
    public url: string,
    public init: { method?: string; mode?: string } = {}
  ) {
    if (!url.startsWith('http')) this.url = ORIGIN + url;
  }
  get method() {
    return this.init.method ?? 'GET';
  }
  get mode() {
    return this.init.mode ?? 'no-cors';
  }
}

const response = (body: string, extra: { ok?: boolean; redirected?: boolean } = {}) => ({
  body,
  ok: true,
  redirected: false,
  ...extra,
  clone() {
    return { ...this };
  },
});

/** Loads sw.js into a sandbox with an in-memory Cache API and a controllable network. */
function loadServiceWorker() {
  const stores = new Map<string, Map<string, unknown>>();
  const listeners: Record<string, (event: any) => void> = {};
  const network = {
    online: true,
    hang: false,
    responses: new Map<string, unknown>(),
    calls: [] as string[],
  };

  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name)!;
    return {
      match: async (req: FakeRequest) => store.get(req.url),
      put: async (req: FakeRequest, res: unknown) => void store.set(req.url, res),
    };
  };

  const windows: any[] = [];

  const sandbox: any = {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type: string, cb: (event: any) => void) => (listeners[type] = cb),
      skipWaiting: jest.fn(),
      clients: {
        claim: jest.fn(),
        matchAll: jest.fn(async () => windows),
        openWindow: jest.fn(),
      },
      registration: { showNotification: jest.fn() },
    },
    caches: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (key: string) => stores.delete(key),
    },
    Request: FakeRequest,
    URL,
    Promise,
    setTimeout,
    fetch: (req: FakeRequest) => {
      network.calls.push(req.url);
      if (!network.online) return Promise.reject(new TypeError('Failed to fetch'));
      if (network.hang) return new Promise(() => {});
      return Promise.resolve(network.responses.get(req.url) ?? response('default:' + req.url));
    },
  };
  vm.runInNewContext(source, sandbox);

  const dispatch = async (request: FakeRequest) => {
    let result: Promise<any> | undefined;
    listeners.fetch({ request, respondWith: (p: Promise<any>) => (result = p) });
    return result ? await result : undefined;
  };
  const waitFor = async (type: string, event: Record<string, unknown>) => {
    let done: Promise<unknown> | undefined;
    listeners[type]({ ...event, waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
  const push = (data: unknown) => waitFor('push', { data });
  const click = async (data?: unknown) => {
    const notification = { close: jest.fn(), data };
    await waitFor('notificationclick', { notification });
    return notification;
  };
  return { dispatch, network, stores, listeners, windows, self: sandbox.self, push, click };
}

const nav = (url: string) => new FakeRequest(url, { mode: 'navigate' });

it('opens pages offline from the last visit, and falls back to the shell for unseen routes', async () => {
  const sw = loadServiceWorker();
  sw.network.responses.set(ORIGIN + '/login', response('login-html'));
  expect((await sw.dispatch(nav('/login'))).body).toBe('login-html');

  sw.network.online = false;
  expect((await sw.dispatch(nav('/login'))).body).toBe('login-html'); // exact copy
  expect((await sw.dispatch(nav('/active'))).body).toBe('login-html'); // generic shell
});

it('prefers fresh pages online and stops waiting for a hanging network when a copy exists', async () => {
  jest.useFakeTimers();
  try {
    const sw = loadServiceWorker();
    sw.network.responses.set(ORIGIN + '/login', response('v1'));
    await sw.dispatch(nav('/login'));
    sw.network.responses.set(ORIGIN + '/login', response('v2'));
    expect((await sw.dispatch(nav('/login'))).body).toBe('v2');

    sw.network.hang = true;
    const pending = sw.dispatch(nav('/login'));
    await jest.advanceTimersByTimeAsync(3100);
    expect((await pending).body).toBe('v2');
  } finally {
    jest.useRealTimers();
  }
});

it('does not cache redirected or failed page responses', async () => {
  const sw = loadServiceWorker();
  sw.network.responses.set(ORIGIN + '/old', response('x', { redirected: true }));
  await sw.dispatch(nav('/old'));
  sw.network.online = false;
  await expect(sw.dispatch(nav('/old'))).rejects.toThrow();
});

it('caches hashed assets forever and serves them without the network', async () => {
  const sw = loadServiceWorker();
  const asset = new FakeRequest('/_expo/static/js/web/entry-abc.js');
  sw.network.responses.set(asset.url, response('js'));
  expect((await sw.dispatch(asset)).body).toBe('js');

  sw.network.online = false;
  sw.network.calls.length = 0;
  expect((await sw.dispatch(asset)).body).toBe('js');
  expect(sw.network.calls).toEqual([]);
});

it('ignores API calls, other origins and non-GET requests', async () => {
  const sw = loadServiceWorker();
  expect(await sw.dispatch(new FakeRequest('https://x.supabase.co/rest/v1/tasks'))).toBeUndefined();
  expect(await sw.dispatch(new FakeRequest('/api/thing'))).toBeUndefined();
  expect(await sw.dispatch(new FakeRequest('/_expo/x.js', { method: 'POST' }))).toBeUndefined();
});

it('removes caches of older versions on activate', async () => {
  const sw = loadServiceWorker();
  sw.stores.set('flowtodo-pages-v0', new Map());
  sw.stores.set('unrelated', new Map());
  let done: Promise<unknown> | undefined;
  sw.listeners.activate({ waitUntil: (p: Promise<unknown>) => (done = p) });
  await done;
  expect([...sw.stores.keys()]).toEqual(['unrelated']);
});

const json = (value: unknown) => ({ json: () => value });
const shown = (sw: ReturnType<typeof loadServiceWorker>) =>
  sw.self.registration.showNotification.mock.calls[0];

describe('push', () => {
  it('shows the pushed notification', async () => {
    const sw = loadServiceWorker();
    await sw.push(json({ title: 'Done', body: 'Rest', tag: 'pomodoro-end', url: '/pomodoro' }));
    expect(shown(sw)).toEqual([
      'Done',
      expect.objectContaining({
        body: 'Rest',
        tag: 'pomodoro-end',
        silent: false,
        data: { url: '/pomodoro' },
      }),
    ]);
  });

  it.each([
    ['no data', null],
    ['invalid JSON', { json: () => JSON.parse('{') }],
    ['a non-object', json('text')],
    ['wrong field types', json({ title: 7, body: {} })],
  ])('shows a generic notification for %s', async (_name, data) => {
    const sw = loadServiceWorker();
    await sw.push(data);
    expect(shown(sw)).toEqual([
      strings.push.fallbackTitle,
      expect.objectContaining({ body: strings.push.fallbackBody, tag: 'pomodoro-end' }),
    ]);
  });

  it('is silent while the app is focused, but still shown', async () => {
    const sw = loadServiceWorker();
    sw.windows.push({ focused: true, visibilityState: 'visible' });
    await sw.push(json({ title: 'Done' }));
    expect(shown(sw)[1]).toEqual(expect.objectContaining({ silent: true }));
  });
});

describe('notificationclick', () => {
  const client = () => ({ focus: jest.fn(), postMessage: jest.fn() });

  it('focuses an open window and asks it to navigate', async () => {
    const sw = loadServiceWorker();
    const open = client();
    sw.windows.push(open);
    const notification = await sw.click({ url: '/pomodoro' });
    expect(notification.close).toHaveBeenCalled();
    expect(open.focus).toHaveBeenCalled();
    expect(open.postMessage).toHaveBeenCalledWith({
      type: 'flowtodo:navigate',
      path: '/pomodoro',
    });
    expect(sw.self.clients.openWindow).not.toHaveBeenCalled();
  });

  it('opens the path when no window is open', async () => {
    const sw = loadServiceWorker();
    await sw.click({ url: '/pomodoro' });
    expect(sw.self.clients.openWindow).toHaveBeenCalledWith('/pomodoro');
  });

  it.each([
    undefined,
    { url: 'https://evil.test/x' },
    { url: '//evil.test/x' },
    { url: 'javascript:alert(1)' },
  ])('never leaves the origin (%j)', async (data) => {
    const sw = loadServiceWorker();
    await sw.click(data);
    expect(sw.self.clients.openWindow).toHaveBeenCalledWith('/');
  });
});
