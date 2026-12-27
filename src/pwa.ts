export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js');
  } catch {
    return null;
  }
}

export function isNotificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export async function enableWicketNotifications(matchId: string): Promise<NotificationPermission | 'unsupported'> {
  if (!isNotificationsSupported()) return 'unsupported';
  const permission = await Notification.requestPermission();
  if (permission === 'granted') {
    try {
      const reg = await navigator.serviceWorker?.ready;
      if (reg && 'pushManager' in reg) {
        // Register local subscription stub for endpoint compatibility
        await fetch('/api/push/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            matchId,
            subscription: {
              endpoint: `local-sw://${matchId}/${Date.now()}`,
              keys: { client: 'krikbuzz-web-notification' },
            },
          }),
        }).catch(() => undefined);
      }
    } catch {
      // ignore push backend sync failures
    }
  }
  return permission;
}

export async function triggerWicketAlert(title: string, body: string): Promise<void> {
  if (!isNotificationsSupported() || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.ready;
    if (reg && 'showNotification' in reg) {
      await reg.showNotification(title, {
        body,
        icon: '/icon.svg',
        badge: '/icon.svg',
        tag: `wicket-${Date.now()}`,
      });
      return;
    }
    new Notification(title, { body, icon: '/icon.svg' });
  } catch {
    // ignore notification errors on restricted environments
  }
}
