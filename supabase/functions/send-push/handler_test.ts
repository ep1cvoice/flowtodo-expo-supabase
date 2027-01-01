import { assert, assertEquals } from '@std/assert';
import { type Delivery, type Deps, handle, isAllowedEndpoint } from './handler.ts';

const delivery = (id: number, endpoint = `https://fcm.googleapis.com/fcm/send/${id}`): Delivery => ({
  dedupe_key: `k${id}`,
  subscription_id: id,
  endpoint,
  p256dh: 'p',
  auth: 'a',
  sound: true,
});

function setup(deliveries: Delivery[], respond: (url: string) => number | Error = () => 201) {
  const calls: string[] = [];
  const removed: number[] = [];
  const logs: string[] = [];
  let claims = 0;
  const deps: Deps = {
    cronSecret: 'secret',
    claim: () => {
      claims += 1;
      return Promise.resolve(deliveries);
    },
    removeSubscription: (id) => {
      removed.push(id);
      return Promise.resolve();
    },
    buildRequest: () => ({ headers: {}, body: new Uint8Array() }),
    fetch: ((url: string, init: RequestInit) => {
      assertEquals(init.redirect, 'manual');
      calls.push(url);
      const result = respond(url);
      return result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve(new Response(null, { status: result }));
    }) as typeof fetch,
    sleep: () => Promise.resolve(),
    log: (message) => logs.push(message),
  };
  const run = async (secret = 'secret') => {
    const res = await handle(
      new Request('http://x', { method: 'POST', headers: { 'x-cron-secret': secret } }),
      deps
    );
    return { status: res.status, body: res.ok ? await res.json() : await res.text() };
  };
  return { deps, run, calls, removed, logs, claims: () => claims };
}

Deno.test('rejects a wrong or missing secret without claiming', async () => {
  const t = setup([delivery(1)]);
  assertEquals((await t.run('nope')).status, 401);
  assertEquals((await t.run('')).status, 401);
  t.deps.cronSecret = '';
  assertEquals((await t.run('')).status, 401);
  assertEquals(t.claims(), 0);
});

Deno.test('one failure does not stop the others; gone subscriptions are removed', async () => {
  const statuses: Record<string, number | Error> = {
    '1': 201,
    '2': 410,
    '3': 404,
    '4': new TypeError('refused: https://fcm.googleapis.com/fcm/send/4'),
    '5': 400,
    '6': 201,
  };
  const t = setup(
    [1, 2, 3, 4, 5, 6].map((id) => delivery(id)),
    (url) => statuses[url.split('/').pop()!]
  );
  assertEquals((await t.run()).body, { sent: 2, removed: 2, failed: 2 });
  assertEquals(t.removed.sort(), [2, 3]);
  assert(t.logs.every((line) => !line.includes('/fcm/send/')), 'endpoints must not be logged');
});

Deno.test('retries 429 and 5xx exactly once', async () => {
  for (const status of [429, 500, 503]) {
    const t = setup([delivery(1)], () => status);
    assertEquals((await t.run()).body, { sent: 0, removed: 0, failed: 1 });
    assertEquals(t.calls.length, 2);
  }
  let first = true;
  const t = setup([delivery(1)], () => (first ? ((first = false), 503) : 201));
  assertEquals((await t.run()).body, { sent: 1, removed: 0, failed: 0 });
});

Deno.test('only calls known push services over https', async () => {
  for (const ok of [
    'https://fcm.googleapis.com/fcm/send/x',
    'https://updates.push.services.mozilla.com/wpush/v2/x',
    'https://web.push.apple.com/x',
    'https://wns2-par02p.notify.windows.com/w/?token=x',
  ]) {
    assert(isAllowedEndpoint(ok), ok);
  }
  const bad = [
    'http://fcm.googleapis.com/x',
    'https://fcm.googleapis.com:8443/x',
    'https://user@fcm.googleapis.com/x',
    'https://fcm.googleapis.com.evil.test/x',
    'https://evilpush.apple.com/x',
    'https://127.0.0.1/x',
    'https://storage.googleapis.com/x',
    'not a url',
  ];
  for (const url of bad) assert(!isAllowedEndpoint(url), url);
  const t = setup(bad.map((url, i) => delivery(i, url)));
  await t.run();
  assertEquals(t.calls, []);
});
