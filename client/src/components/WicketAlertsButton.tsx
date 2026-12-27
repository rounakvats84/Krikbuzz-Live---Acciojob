import { useEffect, useState } from 'react';
import { Bell, BellOff, BellRing } from 'lucide-react';
import { api } from '../api/client';

interface WicketAlertsButtonProps {
  matchId: string;
  isOffline: boolean;
  inTabAlertsEnabled: boolean;
  compact?: boolean;
  onToggleInTabAlerts: (enabled: boolean) => void;
  onNotice: (text: string, tone?: 'emerald' | 'amber') => void;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function isIosSafariNonStandalone(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iP(hone|ad|od)/i.test(ua);
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return isIos && !isStandalone;
}

function arrayBufferToBase64(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return window.btoa(binary);
}

export function WicketAlertsButton({
  matchId,
  isOffline,
  inTabAlertsEnabled,
  compact = false,
  onToggleInTabAlerts,
  onNotice,
}: WicketAlertsButtonProps) {
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [vapidKey, setVapidKey] = useState<string | null>(null);
  const [vapidEnabled, setVapidEnabled] = useState(false);

  // Inspect existing subscription & server VAPID key without ever prompting on page load
  useEffect(() => {
    let cancelled = false;

    async function checkState() {
      try {
        const res = await api.getVapidPublicKey();
        if (!cancelled) {
          setVapidKey(res.publicKey || null);
          setVapidEnabled(res.enabled);
        }
      } catch {
        // Offline or unreachable
      }

      if ('serviceWorker' in navigator && 'PushManager' in window) {
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          const sub = await reg?.pushManager.getSubscription();
          if (!cancelled && sub) {
            setPushSubscribed(true);
          }
        } catch {
          // Incognito or restricted storage
        }
      }
    }

    void checkState();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleToggle() {
    setHint(null);

    if (isOffline) {
      setHint('Wicket push subscription requires an internet connection.');
      return;
    }

    if (isIosSafariNonStandalone()) {
      setHint('On iPhone, tap Share → Add to Home Screen first to enable Wicket Alerts.');
      onToggleInTabAlerts(!inTabAlertsEnabled);
      return;
    }

    const supportsWebPush =
      'Notification' in window &&
      'serviceWorker' in navigator &&
      'PushManager' in window;

    if (!supportsWebPush || !vapidEnabled || !vapidKey) {
      const next = !inTabAlertsEnabled;
      onToggleInTabAlerts(next);
      setHint(
        'Browser push alerts require a normal window with notifications allowed. In-tab wicket alerts ' +
          (next ? 'enabled.' : 'disabled.')
      );
      onNotice(
        next ? 'In-tab wicket alerts ON (visual + chime fallback)' : 'In-tab wicket alerts OFF',
        'amber'
      );
      return;
    }

    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();

      if (pushSubscribed || existing) {
        if (existing) {
          await api.unsubscribePush(existing.endpoint).catch(() => {});
          await existing.unsubscribe().catch(() => {});
        }
        setPushSubscribed(false);
        onToggleInTabAlerts(false);
        onNotice('Wicket push alerts disabled', 'amber');
        return;
      }

      if (Notification.permission === 'denied') {
        const next = !inTabAlertsEnabled;
        onToggleInTabAlerts(next);
        setHint(
          'Browser push alerts require a normal window with notifications allowed. In-tab wicket alerts ' +
            (next ? 'enabled.' : 'disabled.')
        );
        return;
      }

      const permission =
        Notification.permission === 'granted'
          ? 'granted'
          : await Notification.requestPermission();

      if (permission !== 'granted') {
        const next = !inTabAlertsEnabled;
        onToggleInTabAlerts(next);
        setHint(
          'Browser push alerts require a normal window with notifications allowed. In-tab wicket alerts ' +
            (next ? 'enabled.' : 'disabled.')
        );
        return;
      }

      const subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidKey),
      });

      const subJson = subscription.toJSON();
      const p256dh = subJson.keys?.p256dh || arrayBufferToBase64(subscription.getKey('p256dh'));
      const auth = subJson.keys?.auth || arrayBufferToBase64(subscription.getKey('auth'));

      await api.subscribePush({
        endpoint: subscription.endpoint,
        keys: { p256dh, auth },
        matchId,
      });

      setPushSubscribed(true);
      onToggleInTabAlerts(true);
      onNotice('Wicket Alerts ON · You will be notified on every wicket!', 'emerald');
    } catch {
      const next = !inTabAlertsEnabled;
      onToggleInTabAlerts(next);
      setHint(
        'Browser push alerts require a normal window with notifications allowed. Using in-tab wicket alerts while open.'
      );
      onNotice(
        next ? 'In-tab wicket alerts enabled (push blocked in this window)' : 'Wicket alerts disabled',
        'amber'
      );
    } finally {
      setBusy(false);
    }
  }

  const active = pushSubscribed || inTabAlertsEnabled;

  return (
    <div className="relative">
      <button
        type="button"
        disabled={busy}
        onClick={() => void handleToggle()}
        aria-pressed={active}
        aria-label={active ? 'Disable Wicket Alerts' : 'Enable Wicket Alerts'}
        title={
          pushSubscribed
            ? 'Web Push Wicket Alerts active — click to disable'
            : inTabAlertsEnabled
              ? 'In-Tab Wicket Alerts active — click to toggle'
              : 'Enable Wicket Push Alerts'
        }
        className={`inline-flex items-center justify-center gap-1.5 rounded-full border font-label text-[12px] font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-sunset-vermilion disabled:opacity-50 ${
          compact ? 'h-7 w-7 p-0' : 'px-3 py-1'
        } ${
          active
            ? 'border-sunset-vermilion bg-vermilion-tint text-on-primary-container hover:bg-sunset-vermilion/20'
            : 'border-outline bg-transparent text-on-surface hover:border-sunset-vermilion hover:text-vermilion-deep'
        }`}
      >
        {pushSubscribed ? (
          <BellRing className="h-3.5 w-3.5 text-vermilion-deep" strokeWidth={1.5} />
        ) : inTabAlertsEnabled ? (
          <Bell className="h-3.5 w-3.5 text-vermilion-deep" strokeWidth={1.5} />
        ) : (
          <BellOff className="h-3.5 w-3.5" strokeWidth={1.35} />
        )}
        {!compact && (
          <span>
            {pushSubscribed ? 'Alerts On' : inTabAlertsEnabled ? 'In-Tab On' : 'Wicket Alerts'}
          </span>
        )}
      </button>

      {hint && (
        <div
          role="status"
          className="silver-canvas absolute right-0 top-full z-50 mt-2 w-72 rounded-xl border border-sunset-vermilion/60 p-2.5 font-body text-[11.5px] leading-snug text-on-surface shadow-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <span>{hint}</span>
            <button
              type="button"
              onClick={() => setHint(null)}
              aria-label="Dismiss wicket alerts hint"
              className="font-bold text-muted-meta hover:text-on-surface"
            >
              ×
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
