import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '@/core/auth/AuthContext';
import { supabase } from '@/core/supabase/client';
import { useNotificationPrefs } from '@/features/pomodoro/lib/notifications/preferences';
import { onNotificationPermissionChange } from '@/features/push/lib/permissionEvents';
import { syncPushSubscription } from '@/features/push/lib/webPush';
import { isWeb } from '@/shared/lib/platform';
import { useOnReconnect } from '@/shared/providers/NetworkContext';

/**
 * Keeps this browser's push subscription up to date: on start, on sign-in and sign-out, when
 * the options or the permission change, and whenever the app comes back to front (which also
 * catches a new timezone or a subscription replaced by the browser).
 */
export default function PushSync() {
  const { user, loading } = useAuth();
  const { prefs, loaded } = useNotificationPrefs();
  const [revision, setRevision] = useState(0);
  const userId = user?.id ?? null;
  const ready = isWeb && !loading && loaded;
  const { enabled, sound } = prefs;

  useOnReconnect(() => setRevision((value) => value + 1));

  useEffect(() => {
    if (!isWeb) return;
    const bump = () => setRevision((value) => value + 1);
    const offPermission = onNotificationPermissionChange(bump);
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') bump();
    });
    // The session can appear after the account does (offline start or sign-in). No Supabase
    // calls inside the callback (it can deadlock); the effect below runs them later.
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN') bump();
    });
    return () => {
      offPermission();
      appState.remove();
      data.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (ready) void syncPushSubscription({ userId, enabled, sound });
  }, [ready, userId, enabled, sound, revision]);

  return null;
}
