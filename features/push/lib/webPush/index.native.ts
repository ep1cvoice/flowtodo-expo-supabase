import type { PushSyncOptions } from '@/features/push/lib/webPush';

export async function syncPushSubscription(_options: PushSyncOptions): Promise<void> {}

export async function removePushSubscription(_userId: string): Promise<void> {}

export function subscribeToPushNavigation(_onNavigate: (path: string) => void): () => void {
  return () => {};
}

export function needsHomeScreenInstall(): boolean {
  return false;
}
