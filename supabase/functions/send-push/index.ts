import { createClient } from '@supabase/supabase-js';
// @ts-types="npm:@types/web-push@3.6.4"
import { generateRequestDetails } from 'web-push';
import { type Delivery, handle } from './handler.ts';

const TTL_SECONDS = 120;

const env = (name: string): string => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing secret ${name}`);
  return value;
};

const supabase = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const vapidDetails = {
  subject: env('VAPID_SUBJECT'),
  publicKey: env('VAPID_PUBLIC_KEY'),
  privateKey: env('VAPID_PRIVATE_KEY'),
};
const cronSecret = env('PUSH_CRON_SECRET');

Deno.serve((req) =>
  handle(req, {
    cronSecret,
    claim: async () => {
      const { data, error } = await supabase.rpc('claim_due_pushes');
      if (error) throw error;
      return (data ?? []) as Delivery[];
    },
    removeSubscription: async (id) => {
      const { error } = await supabase.from('push_subscriptions').delete().eq('id', id);
      if (error) throw error;
    },
    // Only the encryption and signing come from the library; the request itself is a fetch.
    buildRequest: ({ endpoint, p256dh, auth }, payload) => {
      const details = generateRequestDetails(
        { endpoint, keys: { p256dh, auth } },
        payload,
        { vapidDetails, TTL: TTL_SECONDS, urgency: 'high', contentEncoding: 'aes128gcm' }
      );
      const headers = Object.fromEntries(
        Object.entries(details.headers)
          // fetch sets the length itself.
          .filter(([name]) => name.toLowerCase() !== 'content-length')
          .map(([name, value]) => [name, String(value)])
      );
      return { headers, body: new Uint8Array(details.body!) };
    },
    fetch,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (message) => console.log(message),
  })
);
