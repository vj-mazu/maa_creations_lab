import { BillStatus, Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { toNum } from "./api-utils";
import { dayString } from "./dates";
import { fromPaise, toPaise } from "./money";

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
  const ordered = [...jobs].sort((a, b) => a.entryDate.getTime() - b.entryDate.getTime() || a.createdAt.getTime() - b.createdAt.getTime());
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

/** Job allocations for every job of the given customers. */
export async function jobAllocationsForCustomers(db: Db, customerIds: string[]) {
  const out = new Map<string, JobAlloc>();
  if (customerIds.length === 0) return out;
  const [jobs, payments] = await Promise.all([
    db.dataEntry.findMany({
      where: { customerId: { in: customerIds } },
      select: { id: true, customerId: true, entryDate: true, createdAt: true, totalAmount: true },
    }),
    db.payment.findMany({ where: { customerId: { in: customerIds } }, select: { customerId: true, amount: true, entryId: true } }),
  ]);
  for (const cid of customerIds) {
    const { byJob } = allocateJobs(
      jobs.filter((j) => j.customerId === cid),
      payments.filter((p) => p.customerId === cid)
    );
    byJob.forEach((v, k) => out.set(k, v));
  }
  return out;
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

/** Allocation for every invoice of the given customers. */
export async function allocationsForCustomers(db: Db, customerIds: string[]) {
  const out = new Map<string, Allocation>();
  if (customerIds.length === 0) return out;
  const [bills, entries, jobs] = await Promise.all([
    db.bill.findMany({ where: { customerId: { in: customerIds } }, select: { id: true, status: true, totalAmount: true } }),
    db.dataEntry.findMany({ where: { customerId: { in: customerIds }, billId: { not: null } }, select: { id: true, billId: true } }),
    jobAllocationsForCustomers(db, customerIds),
  ]);
  const jobsOf = new Map<string, string[]>();
  for (const e of entries) jobsOf.set(e.billId!, [...(jobsOf.get(e.billId!) ?? []), e.id]);
  for (const b of bills) out.set(b.id, invoiceAllocation(b, jobsOf.get(b.id) ?? [], jobs));
  return out;
}
