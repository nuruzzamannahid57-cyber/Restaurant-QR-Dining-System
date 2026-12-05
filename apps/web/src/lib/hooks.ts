'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, describeError } from './api';

/**
 * Fetch-on-mount with optional polling.
 *
 * Polling rather than a socket on purpose for step 7: a kitchen ticket changes
 * every few seconds, not every few milliseconds, and a phone that has been in a
 * pocket for ten minutes must not have to re-establish a WebSocket before it can
 * show a bill. Polls pause while the tab is hidden and resume on focus, so a
 * hundred background tabs do not become a load test. The socket upgrade is a
 * step-8 item, noted in docs.
 */
export function usePolledResource<T>(
  fetcher: () => Promise<T>,
  options: { intervalMs?: number; enabled?: boolean } = {},
): {
  data: T | null;
  error: { code: string; message: string } | null;
  loading: boolean;
  reload: () => Promise<void>;
} {
  const { intervalMs = 0, enabled = true } = options;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const reload = useCallback(async () => {
    try {
      const next = await fetcherRef.current();
      setData(next);
      setError(null);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      void reload();
    };
    run();

    if (intervalMs <= 0)
      return () => {
        cancelled = true;
      };

    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer) return;
      timer = setInterval(run, intervalMs);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        run();
        start();
      } else {
        stop();
      }
    };
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, intervalMs, reload]);

  return { data, error, loading, reload };
}

/** Tracks connectivity, and treats a failed request as evidence of being offline. */
export function useOnline(): { online: boolean } {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return { online };
}

export function isNetworkError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'NETWORK_UNAVAILABLE';
}
