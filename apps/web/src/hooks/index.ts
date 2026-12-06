import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext.js';
import type { AuthSession } from '../api/client.js';

export function useDebounce<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export function usePolling(enabled: boolean, intervalMs: number, callback: () => void): void {
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(callback, intervalMs);
    return () => clearInterval(timer);
  }, [enabled, intervalMs, callback]);
}

export function useInfiniteList<T>(items: ReadonlyArray<T>, pageSize = 50) {
  const [limit, setLimit] = useState(pageSize);
  const visibleItems = items.slice(0, limit);
  const hasMore = limit < items.length;
  const loadMore = () => setLimit((prev) => Math.min(prev + pageSize, items.length));
  return { visibleItems, hasMore, loadMore };
}

export function usePermissions(allowedRoles: ReadonlyArray<AuthSession['role']>): boolean {
  const { session } = useAuth();
  return session !== null && allowedRoles.includes(session.role);
}
