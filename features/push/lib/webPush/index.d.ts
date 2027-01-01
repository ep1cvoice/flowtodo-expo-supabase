// Web Push subscription of this browser, so the server can notify while the PWA is suspended
// or closed. Web only (index.web.ts); native keeps its local notifications (index.native.ts).
// Everything is a no-op without EXPO_PUBLIC_VAPID_PUBLIC_KEY.

export interface PushSyncOptions {
  /** The signed-in account, or null when signed out. */
  userId: string | null;
  enabled: boolean;
  sound: boolean;
}

/**
 * Brings the browser subscription and its server row in line with the account and the
 * options. Never asks for permission and never rejects.
 */
export function syncPushSubscription(options: PushSyncOptions): Promise<void>;

/**
 * Call before signing out: deletes the server row (while the session can still do that) and
 * unsubscribes. Resolves even when offline; never rejects.
 */
export function removePushSubscription(userId: string): Promise<void>;

/** Paths requested by tapping a notification while the app is open. */
export function subscribeToPushNavigation(onNavigate: (path: string) => void): () => void;

/** iOS Safari tab: notifications exist only after "Add to Home Screen". */
export function needsHomeScreenInstall(): boolean;
