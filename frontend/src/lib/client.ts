"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Tiny data layer for the client:
 *  - cached GETs (stale-while-revalidate): screens open instantly with the last
 *    data and refresh in the background
 *  - in-flight request de-duplication
 *  - out-of-order protection: only the latest URL's response is used
 *  - invalidate(prefix) after a change, so every screen showing that data reloads
 */

interface CacheEntry {
  data?: unknown;
  promise?: Promise<unknown>;
}

const cache = new Map<string, CacheEntry>();
const listeners = new Set<(prefixes: string[]) => void>();

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "Network error — check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new Event("smc:unauthorized"));
    }
    throw new ApiError(res.status, (data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

function load<T>(url: string): Promise<T> {
  const entry = cache.get(url) ?? {};
  if (entry.promise) return entry.promise as Promise<T>;
  const p = request<T>("GET", url)
    .then((data) => {
      cache.set(url, { data });
      return data;
    })
    .catch((e) => {
      const cur = cache.get(url);
      if (cur) delete cur.promise;
      throw e;
    });
  cache.set(url, { ...entry, promise: p });
  return p;
}

/** POST/PATCH/DELETE. Pass `invalidates` prefixes to refresh affected screens. */
export async function mutate<T = unknown>(
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
  invalidates: string[] = []
): Promise<T> {
  const data = await request<T>(method, url, body);
  if (invalidates.length) invalidate(...invalidates);
  return data;
}

/** Drop cached GETs whose URL starts with any prefix; mounted screens refetch. */
export function invalidate(...prefixes: string[]) {
  for (const key of [...cache.keys()]) {
    if (prefixes.some((p) => key.startsWith(p))) cache.delete(key);
  }
  listeners.forEach((l) => l(prefixes));
}

/** Everything that depends on entries / payments / bills / rates. */
export const MONEY_KEYS = ["/api/entries", "/api/customers", "/api/bills", "/api/payments", "/api/dashboard", "/api/audit"];

type ApiState<T> = { url: string | null; dataUrl?: string | null; data?: T; error?: string; loading: boolean };

export function useApi<T>(url: string | null) {
  const [state, setState] = useState<ApiState<T>>(() => {
    const hit = url ? (cache.get(url)?.data as T | undefined) : undefined;
    return { url, dataUrl: hit !== undefined ? url : undefined, data: hit, loading: Boolean(url) };
  });

  // URL changed (page / filter): switch during render (React-recommended), keeping
  // the previous data on screen until the new response arrives — no flicker.
  if (state.url !== url) {
    const hit = url ? (cache.get(url)?.data as T | undefined) : undefined;
    setState({
      url,
      dataUrl: hit !== undefined ? url : state.dataUrl,
      data: hit !== undefined ? hit : state.data,
      loading: Boolean(url),
    });
  }

  const latest = useRef(url);

  const run = useCallback((u: string) => {
    load<T>(u)
      .then((data) => {
        if (latest.current === u) setState({ url: u, dataUrl: u, data, loading: false });
      })
      .catch((e: Error) => {
        if (latest.current === u) setState((s) => ({ ...s, loading: false, error: e.message }));
      });
  }, []);

  useEffect(() => {
    latest.current = url;
    if (url) run(url); // cached data is already showing; this revalidates
  }, [url, run]);

  useEffect(() => {
    const onInvalidate = (prefixes: string[]) => {
      const u = latest.current;
      if (u && prefixes.some((p) => u.startsWith(p))) run(u);
    };
    listeners.add(onInvalidate);
    return () => {
      listeners.delete(onInvalidate);
    };
  }, [run]);

  const reload = useCallback(() => {
    const u = latest.current;
    if (!u) return;
    cache.delete(u);
    setState((s) => ({ ...s, loading: true, error: undefined }));
    run(u);
  }, [run]);

  return {
    data: state.data,
    error: state.error,
    /** true only when there is nothing to show yet */
    loading: state.loading && state.data === undefined,
    /** true while any fetch for this URL is running */
    refreshing: state.loading,
    /** data belongs to the current URL (not left over from a previous filter) */
    current: url !== null && state.dataUrl === url,
    reload,
  };
}

/** Page number that resets to 1 whenever `filterKey` changes. */
export function usePage(filterKey: string) {
  const [s, set] = useState({ key: filterKey, page: 1 });
  const page = s.key === filterKey ? s.page : 1;
  const setPage = useCallback((p: number) => set({ key: filterKey, page: p }), [filterKey]);
  return [page, setPage] as const;
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function qs(params: Record<string, string | number | boolean | null | undefined>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "" && v !== false) s.set(k, String(v));
  }
  return s.toString();
}
