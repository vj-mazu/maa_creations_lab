/**
 * Proves that the SQL paid / pending maths (used by the screens) gives exactly the same
 * answer as the reference JavaScript maths (allocateJobs) for EVERY job of EVERY customer.
 *   npx tsx scripts/alloc-parity.ts            (reads only; uses DATABASE_URL from .env)
 */
import { PrismaClient } from "@prisma/client";
import { allocateJobs, jobAllocationsForCustomers } from "../src/lib/billing";

const prisma = new PrismaClient();

async function main() {
  const customers = await prisma.customer.findMany({ select: { id: true } });
  let jobsChecked = 0;
  let diffs = 0;
  const statuses: Record<string, number> = { PAID: 0, PARTIAL: 0, PENDING: 0 };
  const BATCH = 25;
  for (let i = 0; i < customers.length; i += BATCH) {
    const ids = customers.slice(i, i + BATCH).map((c) => c.id);
    const [jobs, pays, sql] = await Promise.all([
      prisma.dataEntry.findMany({ where: { customerId: { in: ids } }, select: { id: true, customerId: true, entryDate: true, createdAt: true, totalAmount: true } }),
      prisma.payment.findMany({ where: { customerId: { in: ids } }, select: { customerId: true, amount: true, entryId: true } }),
      jobAllocationsForCustomers(prisma, ids),
    ]);
    for (const cid of ids) {
      const js = allocateJobs(jobs.filter((j) => j.customerId === cid), pays.filter((p) => p.customerId === cid));
      for (const [id, a] of js.byJob) {
        const b = sql.get(id);
        jobsChecked++;
        statuses[a.status]++;
        if (!b || b.paid !== a.paid || b.pending !== a.pending || b.linked !== a.linked || b.status !== a.status) {
          diffs++;
          if (diffs <= 10) console.log("DIFF", id, "js", a, "sql", b);
        }
      }
    }
  }
  console.log(`customers ${customers.length}, jobs compared ${jobsChecked}, differences ${diffs}`, statuses);
  await prisma.$disconnect();
  process.exit(diffs ? 1 : 0);
}
main();
