// Lets the push subscription react as soon as notification permission is answered, wherever
// in the app it was asked.
const listeners = new Set<() => void>();

export function onNotificationPermissionChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitNotificationPermissionChange(): void {
  for (const listener of listeners) listener();
}
