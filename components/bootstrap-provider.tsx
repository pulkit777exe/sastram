'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

export type BootstrapData = {
  unreadNotificationCount: number;
};

// ---------------------------------------------------------------------------
// Notification context — updates on every WS message.
// Only badge/count components should subscribe to this.
// ---------------------------------------------------------------------------
type NotificationContextValue = {
  unreadNotificationCount: number;
  setNotificationCount: (count: number) => void;
  incrementNotificationCount: (delta?: number) => void;
  decrementNotificationCount: (delta?: number) => void;
};

const NotificationContext = createContext<NotificationContextValue | null>(null);

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export function BootstrapProvider({ children }: { children: React.ReactNode }) {
  const [unreadNotificationCount, setUnreadNotificationCountRaw] = useState(0);

  const router = useRouter();
  const mountedRef = useRef(true);

  const isPublicPage = useCallback((): boolean => {
    if (typeof window === 'undefined') return false;
    return window.location.pathname.startsWith('/login');
  }, []);

  const fetchBootstrap = useCallback(async () => {
    if (isPublicPage()) {
      return;
    }

    try {
      const res = await fetch('/api/bootstrap', {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      });

      if (res.status === 401) {
        router.replace('/login?reason=session_expired');
        return;
      }

      if (!res.ok) {
        throw new Error(`Bootstrap failed with status ${res.status}`);
      }

      // Route wraps payloads via ok() -> { success, data: BootstrapData }.
      const body = (await res.json()) as { data?: BootstrapData } & BootstrapData;
      const payload = body.data ?? body;

      if (mountedRef.current) {
        setUnreadNotificationCountRaw(payload.unreadNotificationCount);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof TypeError && err.message === 'Failed to fetch') return;
      toast.error('Failed to load your data.', {
        description: 'Please refresh the page to try again.',
        action: {
          label: 'Refresh',
          onClick: () => window.location.reload(),
        },
        duration: Infinity,
      });
    }
  }, [router, isPublicPage]);

  useEffect(() => {
    (async () => {
      await fetchBootstrap();
    })();
    return () => {
      mountedRef.current = false;
    };
  }, [fetchBootstrap]);

  function setNotificationCount(count: number) {
    setUnreadNotificationCountRaw(Math.max(0, count));
  }

  function incrementNotificationCount(delta: number = 1) {
    setUnreadNotificationCountRaw((prev) => Math.max(0, prev + delta));
  }

  function decrementNotificationCount(delta: number = 1) {
    setUnreadNotificationCountRaw((prev) => Math.max(0, prev - delta));
  }

  const notificationValue = {
    unreadNotificationCount,
    setNotificationCount,
    incrementNotificationCount,
    decrementNotificationCount,
  };

  return <NotificationContext.Provider value={notificationValue}>{children}</NotificationContext.Provider>;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/** Notification count + mutators. Updates on every WS message. */
export function useNotification() {
  const ctx = useContext(NotificationContext);
  if (!ctx) {
    throw new Error('useNotification must be used within BootstrapProvider');
  }
  return ctx;
}
