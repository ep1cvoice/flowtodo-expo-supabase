import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '@/core/supabase/client';
import type { PushSyncOptions } from '@/features/push/lib/webPush';
import { env } from '@/shared/config/env';
import { errorMessage } from '@/shared/lib/errorMessage';
import { logger } from '@/shared/lib/logger';
import { isKnownOffline } from '@/shared/lib/connectivity';
import { withTimeout } from '@/shared/lib/withTimeout';

export const PUSH_STORAGE_KEY = 'flowtodo.push';
const NETWORK_TIMEOUT_MS = 4000;
const WORKER_TIMEOUT_MS = 10_000;
/** The endpoint belongs to another account (row level security rejected the upsert). */
const RLS_VIOLATION = '42501';
const TABLE = 'push_subscriptions';

/** Who this browser's subscription was created for, and with which VAPID key. */
interface Owner {
  userId: string;
  vapidKey: string;
  endpoint: string;
}

const supported = () =>
  typeof window !== 'undefined' &&
  'Notification' in window &&
  'PushManager' in window &&
  typeof navigator !== 'undefined' &&
  'serviceWorker' in navigator;

// Syncs run one after another, so two never create two subscriptions.
let queue: Promise<void> = Promise.resolve();
// Signing out: syncs still queued for this account must not subscribe it again.
let leaving: string | null = null;
let lastSynced: string | null = null;

function toBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function sameKey(subscription: PushSubscription, vapidKey: string): boolean {
  const current = subscription.options?.applicationServerKey;
  // Not exposed by every browser; the stored key covers those.
  if (!current) return true;
  const bytes = new Uint8Array(current);
  const expected = toBytes(vapidKey);
  return bytes.length === expected.length && bytes.every((byte, i) => byte === expected[i]);
}

async function readOwner(): Promise<Owner | null> {
  try {
    const raw = await AsyncStorage.getItem(PUSH_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Owner) : null;
  } catch {
    return null;
  }
}

/**
 * The page's worker, or null. On localhost none is registered and `ready` would never
 * settle, so both calls are bounded.
 */
async function worker(wait: boolean): Promise<ServiceWorkerRegistration | null> {
  try {
    if (wait) {
      return await withTimeout(navigator.serviceWorker.ready, WORKER_TIMEOUT_MS, 'serviceWorker');
    }
    const registration = await withTimeout(
      navigator.serviceWorker.getRegistration(),
      NETWORK_TIMEOUT_MS,
      'serviceWorker'
    );
    return registration ?? null;
  } catch {
    return null;
  }
}

async function deleteRow(endpoint: string): Promise<void> {
  if (isKnownOffline()) return;
  try {
    const { error } = await withTimeout(
      supabase.from(TABLE).delete().eq('endpoint', endpoint),
      NETWORK_TIMEOUT_MS,
      'deletePushSubscription'
    );
    if (error) throw error;
  } catch (err) {
    // The push service answers 410 for it from now on, and the server then removes the row.
    logger.warn('Failed to delete push subscription:', errorMessage(err));
  }
}

/** Forgets this browser's subscription. `deleteServerRow` needs the owner's session. */
async function drop(deleteServerRow: boolean): Promise<void> {
  lastSynced = null;
  const registration = await worker(false);
  const subscription =
    (await withTimeout(
      Promise.resolve(registration?.pushManager?.getSubscription()),
      NETWORK_TIMEOUT_MS,
      'pushSubscription'
    )) ?? null;
  const endpoint = subscription?.endpoint ?? (await readOwner())?.endpoint;
  if (deleteServerRow && endpoint) await deleteRow(endpoint);
  await withTimeout(
    Promise.resolve(subscription?.unsubscribe()),
    NETWORK_TIMEOUT_MS,
    'unsubscribe'
  );
  await AsyncStorage.removeItem(PUSH_STORAGE_KEY);
}

async function sync({ userId, enabled, sound }: PushSyncOptions, vapidKey: string) {
  if (userId && userId === leaving) return;
  const owner = await readOwner();
  // Signed out or another account: the previous user's pushes must not arrive here.
  if (owner && owner.userId !== userId) await drop(false);
  if (!userId || Notification.permission !== 'granted') return;

  // An account restored offline has no session yet; the server would reject its writes.
  const { data } = await supabase.auth.getSession();
  if (data.session?.user.id !== userId) return;

  const registration = await worker(true);
  if (!registration?.pushManager) return;

  const current = await readOwner();
  let subscription = await registration.pushManager.getSubscription();
  const owned =
    !!subscription &&
    current?.userId === userId &&
    current.vapidKey === vapidKey &&
    sameKey(subscription, vapidKey);
  // Unknown owner or a replaced VAPID key: start over.
  if (subscription && !owned) {
    await subscription.unsubscribe();
    subscription = null;
  }

  // A second attempt only if the endpoint turns out to be registered to someone else.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!subscription) {
      if (!enabled || leaving === userId) return;
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: toBytes(vapidKey),
      });
    }
    const { endpoint } = subscription;
    const { p256dh, auth } = subscription.toJSON().keys ?? {};
    if (!p256dh || !auth) return;

    const previous = await readOwner();
    // Recorded before the upload, so a failed one does not replace the subscription again.
    await AsyncStorage.setItem(
      PUSH_STORAGE_KEY,
      JSON.stringify({ userId, vapidKey, endpoint } satisfies Owner)
    );
    // The browser rotated the subscription: remove the row of the old one.
    if (previous?.userId === userId && previous.endpoint !== endpoint) {
      await deleteRow(previous.endpoint);
    }

    const row = {
      user_id: userId,
      endpoint,
      p256dh,
      auth,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      pomodoro_enabled: enabled,
      sound,
    };
    const signature = JSON.stringify(row);
    if (signature === lastSynced || leaving === userId) return;

    const { error } = await withTimeout(
      supabase
        .from(TABLE)
        .upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: 'endpoint' }),
      NETWORK_TIMEOUT_MS,
      'savePushSubscription'
    );
    if (!error) {
      lastSynced = signature;
      return;
    }
    if (error.code !== RLS_VIOLATION) throw error;
    await subscription.unsubscribe();
    subscription = null;
  }
}

export function syncPushSubscription(options: PushSyncOptions): Promise<void> {
  const vapidKey = env.vapidPublicKey;
  if (!vapidKey || !supported()) return Promise.resolve();
  if (options.userId !== leaving) leaving = null;
  queue = queue
    .then(() => sync(options, vapidKey))
    .catch((err) => logger.warn('Failed to sync push subscription:', errorMessage(err)));
  return queue;
}

export async function removePushSubscription(userId: string): Promise<void> {
  if (!env.vapidPublicKey || !supported()) return;
  leaving = userId;
  try {
    // A sync in progress finishes first, so it cannot restore what is removed here.
    await withTimeout(queue, NETWORK_TIMEOUT_MS, 'pushQueue');
  } catch {
    // Never block signing out.
  }
  try {
    await drop(true);
  } catch (err) {
    logger.warn('Failed to remove push subscription:', errorMessage(err));
  }
}

export function subscribeToPushNavigation(onNavigate: (path: string) => void): () => void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return () => {};
  const container = navigator.serviceWorker;
  // Sent by `notificationclick` in public/sw.js.
  const listener = (event: MessageEvent) => {
    const { type, path } = event.data ?? {};
    if (type === 'flowtodo:navigate' && typeof path === 'string') onNavigate(path);
  };
  container.addEventListener('message', listener);
  // Messages are held back until asked for when only addEventListener is used.
  container.startMessages?.();
  return () => container.removeEventListener('message', listener);
}

export function needsHomeScreenInstall(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  // Safari exposes Notification on iOS only to installed web apps.
  if (typeof (globalThis as { Notification?: unknown }).Notification !== 'undefined') return false;
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    // iPadOS presents itself as a Mac.
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone =
    (navigator as { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true;
  return ios && !standalone;
}
