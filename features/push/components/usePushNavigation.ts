import { useEffect } from 'react';
import { router, type Href } from 'expo-router';
import { subscribeToPushNavigation } from '@/features/push/lib/webPush';

/** Opens the page a tapped notification points to (without reloading the app). */
export function usePushNavigation(): void {
  useEffect(() => subscribeToPushNavigation((path) => router.navigate(path as Href)), []);
}
