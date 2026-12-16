import { BillStatus, Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { toNum } from "./api-utils";
import { dayString } from "./dates";
import { fmtMoney, fromPaise, jobNoLabel, toPaise } from "./money";
import { HttpError } from "./api-utils";

type Db = Prisma.TransactionClient | typeof prisma;

export type PayStatus = "PAID" | "PARTIAL" | "PENDING" | "CANCELLED";

/** Total billed (all entries), total paid, balance for one customer — exact DB sums. */
export async function customerTotals(db: Db, customerId: string) {
  const [e, p, unbilled] = await Promise.all([
    db.dataEntry.aggregate({
      where: { customerId },
      _sum: { totalAmount: true, sheetPages: true },
      _count: true,
    }),
    db.payment.aggregate({ where: { customerId }, _sum: { amount: true }, _count: true }),
    db.dataEntry.aggregate({
      where: { customerId, billId: null },
      _sum: { totalAmount: true },
      _count: true,
    }),
  ]);
  const totalBilled = toNum(e._sum.totalAmount);
  const totalPaid = toNum(p._sum.amount);
  return {
    totalWork: totalBilled,
    totalBilled,
    totalPaid,
    /** positive = customer owes us; negative = advance / credit */
    balance: fromPaise(toPaise(totalBilled) - toPaise(totalPaid)),
    totalPages: e._sum.sheetPages ?? 0,
    entryCount: e._count,
    paymentCount: p._count,
    unbilledAmount: toNum(unbilled._sum.totalAmount),
    unbilledCount: unbilled._count,
  };
}

interface BillLike {
  id: string;
  billDate: Date;
  billNo: number;
  totalAmount: Prisma.Decimal | number;
  gstRate: Prisma.Decimal | number;
  status: BillStatus;
}

export type JobStatus = "PAID" | "PARTIAL" | "PENDING";

export interface JobAlloc {
  paid: number;
  pending: number;
  /** part of `paid` that came from payments given for this job itself */
  linked: number;
  status: JobStatus;
}

export interface JobLike {
  id: string;
  entryDate: Date;
  createdAt: Date;
  totalAmount: Prisma.Decimal | number;
}

export interface PaymentLike {
  amount: Prisma.Decimal | number;
  /** set when the payment was given for a specific job */
  entryId: string | null;
}

/**
 * Paid / pending of every job of ONE customer.
 * 1. A payment given for a job fills that job first (up to its total).
 * 2. General payments, plus any job payment larger than its job, clear the
 *    oldest jobs first (by job date).
 * Invariant: sum(job.paid) + leftover = total paid by the customer.
 */
export function allocateJobs(jobs: JobLike[], payments: PaymentLike[]) {
  const ordered = [...jobs].sort(
    (a, b) => a.entryDate.getTime() - b.entryDate.getTime() || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
  const total = new Map(ordered.map((j) => [j.id, toPaise(j.totalAmount)]));
  const linkedIn = new Map<string, number>();
  let pool = 0;
  for (const p of payments) {
    const amt = toPaise(p.amount);
    if (p.entryId && total.has(p.entryId)) linkedIn.set(p.entryId, (linkedIn.get(p.entryId) ?? 0) + amt);
    else pool += amt;
  }
  const paid = new Map<string, number>();
  const linked = new Map<string, number>();
  for (const j of ordered) {
    const got = linkedIn.get(j.id) ?? 0;
    const use = Math.min(got, total.get(j.id)!);
    paid.set(j.id, use);
    linked.set(j.id, use);
    pool += got - use;
  }
  for (const j of ordered) {
    const open = total.get(j.id)! - paid.get(j.id)!;
    const use = Math.min(Math.max(pool, 0), open);
    paid.set(j.id, paid.get(j.id)! + use);
    pool -= use;
  }
  const byJob = new Map<string, JobAlloc>();
  for (const j of ordered) {
    const t = total.get(j.id)!;
    const pd = paid.get(j.id)!;
    byJob.set(j.id, {
      paid: fromPaise(pd),
      pending: fromPaise(t - pd),
      linked: fromPaise(linked.get(j.id)!),
      status: t - pd === 0 ? "PAID" : pd > 0 ? "PARTIAL" : "PENDING",
    });
  }
  return { byJob, leftover: fromPaise(Math.max(pool, 0)) };
}

/**
 * The same rules as allocateJobs(), computed inside PostgreSQL so it stays fast with
 * millions of jobs (nothing is shipped to the app except the rows asked for).
 * Order of jobs inside a customer: date, then time entered, then id (always stable).
 * It is checked against allocateJobs() by scripts/alloc-parity.mjs.
 *
 * Gives a CTE named `alloc` with one row per job of the customers in scope:
 * id, "customerId", total, used (= linked money counted for this job), paid.
 */
export function allocCte(scope: (column: string) => Prisma.Sql) {
  return Prisma.sql`
    jl AS (
      SELECT d.id, d."customerId", d."entryDate", d."createdAt", d."totalAmount" AS total, COALESCE(l.linked, 0) AS linked
      FROM "DataEntry" d
      LEFT JOIN (
        SELECT "entryId", SUM(amount) AS linked FROM "Payment"
        WHERE "entryId" IS NOT NULL AND ${scope('"customerId"')} GROUP BY "entryId"
      ) l ON l."entryId" = d.id
      WHERE ${scope('d."customerId"')}
    ),
    gp AS (
      SELECT "customerId", SUM(amount) AS general FROM "Payment"
      WHERE "entryId" IS NULL AND ${scope('"customerId"')} GROUP BY "customerId"
    ),
    ju AS (
      SELECT jl.id, jl."customerId", jl."entryDate", jl."createdAt", jl.total,
             LEAST(jl.linked, jl.total) AS used,
             jl.linked - LEAST(jl.linked, jl.total) AS overflow,
             jl.total - LEAST(jl.linked, jl.total) AS open
      FROM jl
    ),
    alloc AS (
      SELECT x.id, x."customerId", x.total, x.used,
             x.used + GREATEST(0, LEAST(x.open, x.pool - (x.cum - x.open))) AS paid
      FROM (
        SELECT ju.id, ju."customerId", ju.total, ju.used, ju.open,
               COALESCE(gp.general, 0) + SUM(ju.overflow) OVER (PARTITION BY ju."customerId" COLLATE "C") AS pool,
               SUM(ju.open) OVER (PARTITION BY ju."customerId" COLLATE "C" ORDER BY ju."entryDate", ju."createdAt", ju.id COLLATE "C"
                                  ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum
        FROM ju LEFT JOIN gp ON gp."customerId" = ju."customerId"
      ) x
    )`;
}

/** scope: only these customers */
export const inCustomers = (ids: string[]) => (column: string) => Prisma.sql`${Prisma.raw(column)} = ANY(${ids}::text[])`;
/** scope: every customer */
export const allCustomers = () => Prisma.sql`TRUE`;

export function toAlloc(total: unknown, paid: unknown, used: unknown): JobAlloc {
  const t = toPaise(total);
  const p = toPaise(paid);
  return {
    paid: fromPaise(p),
    pending: fromPaise(t - p),
    linked: fromPaise(toPaise(used)),
    status: t - p === 0 ? "PAID" : p > 0 ? "PARTIAL" : "PENDING",
  };
}

/** Job allocations of the given customers; `onlyJobIds` limits what is returned (not how it is worked out). */
export async function jobAllocationsForCustomers(db: Db, customerIds: string[], onlyJobIds?: string[]) {
  const out = new Map<string, JobAlloc>();
  if (customerIds.length === 0 || (onlyJobIds && onlyJobIds.length === 0)) return out;
  const rows = await db.$queryRaw<{ id: string; total: unknown; paid: unknown; used: unknown }[]>(
    Prisma.sql`WITH ${allocCte(inCustomers(customerIds))}
      SELECT id, total, paid, used FROM alloc ${onlyJobIds ? Prisma.sql`WHERE id = ANY(${onlyJobIds}::text[])` : Prisma.empty}`
  );
  for (const r of rows) out.set(r.id, toAlloc(r.total, r.paid, r.used));
  return out;
}

/**
 * A payment given for a job can never be more than what is still pending on that job.
 * Call it inside the transaction, BEFORE the payment is saved (when correcting a payment, with that payment
 * already set to 0, so it is not counted against itself).
 */
export async function assertWithinJobPending(db: Db, customerId: string, jobId: string, jobNo: string, amount: number) {
  const a = (await jobAllocationsForCustomers(db, [customerId], [jobId])).get(jobId);
  if (!a) throw new HttpError(404, "Job not found");
  const pendingPaise = toPaise(a.pending);
  if (toPaise(amount) > pendingPaise) {
    throw new HttpError(
      400,
      pendingPaise === 0
        ? `${jobNoLabel(jobNo)} is already fully paid. Nothing more can be paid for it.`
        : `${fmtMoney(amount)} is more than the ${fmtMoney(fromPaise(pendingPaise))} still pending on ${jobNoLabel(jobNo)}. Enter ${fmtMoney(fromPaise(pendingPaise))} or less.`
    );
  }
}

export interface Allocation {
  paid: number;
  due: number;
  /** part of `paid` that came from payments given for this invoice's own jobs */
  jobAdvance: number;
  payStatus: PayStatus;
}

/** Invoice status = sum of its jobs' paid amounts. */
export function invoiceAllocation(
  bill: { status: BillStatus; totalAmount: Prisma.Decimal | number },
  jobIds: string[],
  jobs: Map<string, JobAlloc>
): Allocation {
  if (bill.status !== BillStatus.ACTIVE) return { paid: 0, due: 0, jobAdvance: 0, payStatus: "CANCELLED" };
  let paid = 0;
  let linked = 0;
  for (const id of jobIds) {
    const a = jobs.get(id);
    if (a) {
      paid += toPaise(a.paid);
      linked += toPaise(a.linked);
    }
  }
  const total = toPaise(bill.totalAmount);
  const due = total - paid;
  return { paid: fromPaise(paid), due: fromPaise(due), jobAdvance: fromPaise(linked), payStatus: due === 0 ? "PAID" : paid > 0 ? "PARTIAL" : "PENDING" };
}

export function serializeBill(
  b: BillLike & {
    fromDate: Date;
    toDate: Date;
    customerId: string;
    customerName: string;
    totalPages: number;
    entryCount: number;
    notes: string | null;
    cancelledAt: Date | null;
    cancelReason: string | null;
    createdAt: Date;
  },
  alloc?: Allocation
) {
  return {
    id: b.id,
    billNo: b.billNo,
    customerId: b.customerId,
    customerName: b.customerName,
    billDate: dayString(b.billDate),
    fromDate: dayString(b.fromDate),
    toDate: dayString(b.toDate),
    totalPages: b.totalPages,
    entryCount: b.entryCount,
    totalAmount: toNum(b.totalAmount),
    gstRate: toNum(b.gstRate),
    status: b.status,
    notes: b.notes,
    cancelledAt: b.cancelledAt,
    cancelReason: b.cancelReason,
    createdAt: b.createdAt,
    paid: alloc?.paid ?? 0,
    due: alloc?.due ?? 0,
    jobAdvance: alloc?.jobAdvance ?? 0,
    payStatus: alloc?.payStatus ?? (b.status === BillStatus.ACTIVE ? "PENDING" : "CANCELLED"),
  };
}

/** Payment allocation of the given invoices (sum over each invoice's jobs). */
export async function allocationsForBills(db: Db, billIds: string[]) {
  const out = new Map<string, Allocation>();
  if (billIds.length === 0) return out;
  const bills = await db.bill.findMany({ where: { id: { in: billIds } }, select: { id: true, customerId: true, status: true, totalAmount: true } });
  const customerIds = [...new Set(bills.map((b) => b.customerId))];
  const rows = await db.$queryRaw<{ bill_id: string; paid: unknown; used: unknown }[]>(
    Prisma.sql`WITH ${allocCte(inCustomers(customerIds))}
      SELECT d."billId" AS bill_id, SUM(a.paid) AS paid, SUM(a.used) AS used
      FROM alloc a JOIN "DataEntry" d ON d.id = a.id
      WHERE d."billId" = ANY(${billIds}::text[])
      GROUP BY d."billId"`
  );
  const byBill = new Map(rows.map((r) => [r.bill_id, r]));
  for (const b of bills) {
    if (b.status !== BillStatus.ACTIVE) {
      out.set(b.id, { paid: 0, due: 0, jobAdvance: 0, payStatus: "CANCELLED" });
      continue;
    }
    const r = byBill.get(b.id);
    const paid = toPaise(r?.paid);
    const due = toPaise(b.totalAmount) - paid;
    out.set(b.id, { paid: fromPaise(paid), due: fromPaise(due), jobAdvance: fromPaise(toPaise(r?.used)), payStatus: due === 0 ? "PAID" : paid > 0 ? "PARTIAL" : "PENDING" });
  }
  return out;
}
