// Sends the Web Push notifications that are due. No runtime dependencies, so it can be tested
// without a network (handler_test.ts); index.ts wires in Supabase and Web Push.

export interface Delivery {
  dedupe_key: string;
  subscription_id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  sound: boolean;
}

export interface PushRequest {
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer>;
}

export interface Deps {
  cronSecret: string;
  /** Records and returns the due deliveries (claim_due_pushes). */
  claim: () => Promise<Delivery[]>;
  removeSubscription: (id: number) => Promise<void>;
  /** Encrypts the payload and signs the VAPID headers. */
  buildRequest: (delivery: Delivery, payload: string) => PushRequest;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  log: (message: string) => void;
}

// The same texts as strings.pomodoro in the app (features/push/tests keeps them identical).
// Nothing about the task is ever sent.
export const PUSH_TITLE = 'Pomodoro finished';
export const PUSH_BODY = 'Time for a short rest.';

const REQUEST_TIMEOUT_MS = 5000;
const MAX_RETRY_WAIT_MS = 2000;
const BATCH_SIZE = 20;

// Endpoints are supplied by users: only the browsers' push services are ever called.
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com'];
const PUSH_HOST_SUFFIXES = ['.push.services.mozilla.com', '.push.apple.com', '.notify.windows.com'];

export function isAllowedEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  const host = url.hostname;
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

const hostOf = (endpoint: string): string => {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return 'invalid URL';
  }
};

/** Compares without leaking, through timing, how much of the secret matched. */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const digest = async (value: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

type Outcome = 'sent' | 'removed' | 'failed';

async function send(delivery: Delivery, deps: Deps): Promise<Outcome> {
  // The endpoint is a capability URL, so only its host is logged.
  const host = hostOf(delivery.endpoint);
  if (!isAllowedEndpoint(delivery.endpoint)) {
    deps.log(`Skipped an endpoint on an unknown host: ${host}`);
    return 'failed';
  }
  const request = deps.buildRequest(
    delivery,
    JSON.stringify({
      title: PUSH_TITLE,
      body: PUSH_BODY,
      tag: 'pomodoro-end',
      url: '/pomodoro',
      silent: !delivery.sound,
    })
  );

  for (let attempt = 0; ; attempt++) {
    const response = await deps.fetch(delivery.endpoint, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      // A redirect could lead outside the allowed hosts.
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await response.body?.cancel();
    const { status } = response;

    if (status >= 200 && status < 300) return 'sent';
    if (status === 404 || status === 410) {
      await deps.removeSubscription(delivery.subscription_id);
      return 'removed';
    }
    if (attempt === 0 && (status === 429 || status >= 500)) {
      const retryAfter = Number(response.headers.get('retry-after')) * 1000;
      await deps.sleep(Math.min(retryAfter > 0 ? retryAfter : 500, MAX_RETRY_WAIT_MS));
      continue;
    }
    deps.log(`Push to ${host} failed with status ${status}`);
    return 'failed';
  }
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const secret = req.headers.get('x-cron-secret') ?? '';
  if (!deps.cronSecret || !(await sameSecret(secret, deps.cronSecret))) {
    return new Response('Unauthorized', { status: 401 });
  }

  let deliveries: Delivery[];
  try {
    deliveries = await deps.claim();
  } catch (err) {
    deps.log(`Claim failed: ${(err as Error)?.message ?? err}`);
    return new Response('Claim failed', { status: 500 });
  }

  const counts: Record<Outcome, number> = { sent: 0, removed: 0, failed: 0 };
  for (let i = 0; i < deliveries.length; i += BATCH_SIZE) {
    const results = await Promise.allSettled(
      deliveries.slice(i, i + BATCH_SIZE).map((delivery) => send(delivery, deps))
    );
    for (const result of results) {
      if (result.status === 'fulfilled') {
        counts[result.value] += 1;
      } else {
        counts.failed += 1;
        // Error names only: messages from fetch contain the endpoint.
        deps.log(`Push failed: ${(result.reason as Error)?.name ?? 'Error'}`);
      }
    }
  }
  return Response.json(counts);
}
