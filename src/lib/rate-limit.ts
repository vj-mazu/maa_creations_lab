/**
 * Slows down password guessing: after MAX_FAILS wrong passwords for the same email
 * (or the same address behind a proxy), logins for it are refused for BLOCK_MS.
 * Kept in memory (resets when the app restarts) — enough for one shop server.
 */
const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;

interface Entry {
  count: number;
  first: number;
  blockedUntil: number;
}
const g = globalThis as unknown as { __loginFails?: Map<string, Entry> };
const store = (g.__loginFails ??= new Map<string, Entry>());

function prune(now: number) {
  if (store.size < 1000) return;
  for (const [k, v] of store) if (v.blockedUntil < now && now - v.first > WINDOW_MS) store.delete(k);
}

/** seconds left if any of the keys is blocked, else 0 */
export function blockedFor(keys: string[]): number {
  const now = Date.now();
  let wait = 0;
  for (const k of keys) {
    const e = store.get(k);
    if (e && e.blockedUntil > now) wait = Math.max(wait, Math.ceil((e.blockedUntil - now) / 1000));
  }
  return wait;
}

export function recordFailure(keys: string[]) {
  const now = Date.now();
  prune(now);
  for (const k of keys) {
    let e = store.get(k);
    if (!e || now - e.first > WINDOW_MS) e = { count: 0, first: now, blockedUntil: 0 };
    e.count++;
    if (e.count >= MAX_FAILS) e.blockedUntil = now + BLOCK_MS;
    store.set(k, e);
  }
}

export function clearFailures(keys: string[]) {
  for (const k of keys) store.delete(k);
}
