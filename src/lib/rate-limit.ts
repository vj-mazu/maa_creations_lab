import { prisma } from "@/lib/prisma";

/**
 * Slows down password guessing: after MAX_FAILS wrong passwords for the same email
 * (or the same address behind a proxy), logins for it are refused for BLOCK_MS.
 * Kept in the database so it holds on serverless hosts (Vercel) and across restarts.
 */
const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;

/** seconds left if any of the keys is blocked, else 0 */
export async function blockedFor(keys: string[]): Promise<number> {
  const now = Date.now();
  const rows = await prisma.loginAttempt.findMany({ where: { key: { in: keys } } });
  let wait = 0;
  for (const r of rows) {
    const until = r.blockedUntil?.getTime() ?? 0;
    if (until > now) wait = Math.max(wait, Math.ceil((until - now) / 1000));
  }
  return wait;
}

export async function recordFailure(keys: string[]): Promise<void> {
  const now = new Date();
  for (const key of keys) {
    await prisma.$transaction(async (tx) => {
      const row = await tx.loginAttempt.findUnique({ where: { key } });
      const fresh = !row || now.getTime() - row.first.getTime() > WINDOW_MS;
      const count = fresh ? 1 : row.count + 1;
      const blockedUntil = count >= MAX_FAILS ? new Date(now.getTime() + BLOCK_MS) : fresh ? null : row.blockedUntil;
      await tx.loginAttempt.upsert({
        where: { key },
        create: { key, count, first: now, blockedUntil },
        update: { count, first: fresh ? now : row.first, blockedUntil },
      });
    });
  }
  // keep the table small: drop old rows that no longer block anything
  const old = new Date(now.getTime() - WINDOW_MS - BLOCK_MS);
  await prisma.loginAttempt.deleteMany({
    where: { first: { lt: old }, OR: [{ blockedUntil: null }, { blockedUntil: { lt: now } }] },
  });
}

export async function clearFailures(keys: string[]): Promise<void> {
  await prisma.loginAttempt.deleteMany({ where: { key: { in: keys } } });
}
