import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, HttpError } from "@/lib/api-utils";
import { dayString, endOfMonth, parseDay } from "@/lib/dates";
import { dayText } from "@/lib/entries";
import { allocationsForBills, jobAllocationsForCustomers } from "@/lib/billing";
import { getBusiness } from "@/lib/business";
import { logAudit } from "@/lib/audit";
import { fromPaise, toPaise } from "@/lib/money";

// a big month/export can take a while; hosts like Vercel stop a request after this many seconds
export const maxDuration = 60;

/**
 * Everything that happened in one month, for the monthly safety PDF:
 * jobs, payments, invoices, expenses, and what every customer owed at the end of the month.
 *   GET /api/reports/monthly?month=2026-12
 */
export async function GET(req: NextRequest) {
  try {
    const session = await requireAuth();
    const month = req.nextUrl.searchParams.get("month") ?? "";
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, "Choose a month like 2026-12.");
    const from = `${month}-01`;
    const to = endOfMonth(from);
    const range = { gte: parseDay(from), lte: parseDay(to) };

    const [business, entries, payments, bills, expenses, balanceRows] = await Promise.all([
      getBusiness(prisma),
      prisma.dataEntry.findMany({
        where: { entryDate: range },
        orderBy: [{ entryDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          jobNo: true,
          entryDate: true,
          customerId: true,
          notes: true,
          sheetName: true,
          sheetPages: true,
          coverPageName: true,
          coverPageQty: true,
          specialSheetName: true,
          specialSheetQty: true,
          totalAmount: true,
          customer: { select: { name: true } },
          bill: { select: { billNo: true } },
        },
      }),
      prisma.payment.findMany({
        where: { paymentDate: range },
        orderBy: [{ paymentDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          paymentDate: true,
          amount: true,
          mode: true,
          reference: true,
          notes: true,
          customer: { select: { name: true } },
          entry: { select: { jobNo: true } },
        },
      }),
      prisma.bill.findMany({
        where: { billDate: range },
        orderBy: [{ billNo: "asc" }, { id: "asc" }],
        select: { id: true, billNo: true, billDate: true, totalAmount: true, entryCount: true, status: true, customerName: true },
      }),
      prisma.expenditure.findMany({
        where: { expenseDate: range },
        orderBy: [{ expenseDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        select: { id: true, expenseDate: true, title: true, vendor: true, category: true, mode: true, amount: true },
      }),
      // what each customer owed at the start and at the end of the month (work dated up to that day minus payments dated up to it)
      prisma.$queryRaw<{ id: string; name: string; open_work: unknown; open_paid: unknown; close_work: unknown; close_paid: unknown }[]>(Prisma.sql`
        SELECT c.id, c.name,
               COALESCE(w.open_work, 0) AS open_work, COALESCE(p.open_paid, 0) AS open_paid,
               COALESCE(w.close_work, 0) AS close_work, COALESCE(p.close_paid, 0) AS close_paid
        FROM "Customer" c
        LEFT JOIN (
          SELECT "customerId",
                 SUM("totalAmount") FILTER (WHERE "entryDate" < ${dayText(from)}::timestamp) AS open_work,
                 SUM("totalAmount") AS close_work
          FROM "DataEntry" WHERE "entryDate" <= ${dayText(to)}::timestamp GROUP BY "customerId"
        ) w ON w."customerId" = c.id
        LEFT JOIN (
          SELECT "customerId",
                 SUM(amount) FILTER (WHERE "paymentDate" < ${dayText(from)}::timestamp) AS open_paid,
                 SUM(amount) AS close_paid
          FROM "Payment" WHERE "paymentDate" <= ${dayText(to)}::timestamp GROUP BY "customerId"
        ) p ON p."customerId" = c.id
        WHERE w."customerId" IS NOT NULL OR p."customerId" IS NOT NULL
        ORDER BY c.name ASC, c.id ASC`),
    ]);

    // payment status of this month's jobs and invoices, as of today
    const jobAlloc = await jobAllocationsForCustomers(
      prisma,
      [...new Set(entries.map((e) => e.customerId))],
      entries.map((e) => e.id)
    );
    const billAlloc = await allocationsForBills(prisma, bills.map((b) => b.id));

    const sum = (values: unknown[]) => fromPaise(values.reduce<number>((s, v) => s + toPaise(v), 0));
    let opening = 0;
    let closing = 0;
    let advance = 0;
    const balances: { name: string; work: number; paid: number; balance: number }[] = [];
    for (const r of balanceRows) {
      opening += toPaise(r.open_work) - toPaise(r.open_paid);
      const bal = toPaise(r.close_work) - toPaise(r.close_paid);
      closing += bal;
      if (bal < 0) advance += -bal;
      if (bal !== 0) balances.push({ name: r.name, work: fromPaise(toPaise(r.close_work)), paid: fromPaise(toPaise(r.close_paid)), balance: fromPaise(bal) });
    }
    balances.sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));

    const byMethod = new Map<string, number>();
    for (const p of payments) byMethod.set(p.mode, (byMethod.get(p.mode) ?? 0) + toPaise(p.amount));
    const byCategory = new Map<string, number>();
    for (const x of expenses) byCategory.set(x.category, (byCategory.get(x.category) ?? 0) + toPaise(x.amount));

    const work = sum(entries.map((e) => e.totalAmount));
    const received = sum(payments.map((p) => p.amount));
    const spent = sum(expenses.map((x) => x.amount));

    await logAudit(prisma, session, "EXPORT", "Export", null, `Downloaded monthly report PDF for ${month}`);

    return NextResponse.json({
      month,
      from,
      to,
      business,
      summary: {
        jobCount: entries.length,
        pages: entries.reduce((s, e) => s + (e.sheetPages ?? 0), 0),
        work,
        received,
        paymentCount: payments.length,
        expenses: spent,
        expenseCount: expenses.length,
        netCash: fromPaise(toPaise(received) - toPaise(spent)),
        invoiceCount: bills.filter((b) => b.status === "ACTIVE").length,
        invoiced: sum(bills.filter((b) => b.status === "ACTIVE").map((b) => b.totalAmount)),
        openingBalance: fromPaise(opening),
        closingBalance: fromPaise(closing),
        advanceHeld: fromPaise(advance),
      },
      jobs: entries.map((e) => ({
        date: dayString(e.entryDate),
        jobNo: e.jobNo,
        customer: e.customer.name,
        particulars: [
          e.sheetName ? `${e.sheetName} ${e.sheetPages ?? 0} pg` : null,
          e.coverPageName ? `${e.coverPageName} x ${e.coverPageQty ?? 0}` : null,
          e.specialSheetName ? `${e.specialSheetName} x ${e.specialSheetQty ?? 0}` : null,
        ]
          .filter(Boolean)
          .join(", "),
        notes: e.notes,
        invoiceNo: e.bill?.billNo ?? null,
        total: fromPaise(toPaise(e.totalAmount)),
        status: jobAlloc.get(e.id)?.status ?? "PENDING",
      })),
      payments: payments.map((p) => ({
        date: dayString(p.paymentDate),
        customer: p.customer.name,
        jobNo: p.entry?.jobNo ?? null,
        mode: p.mode,
        reference: p.reference || p.notes || null,
        amount: fromPaise(toPaise(p.amount)),
      })),
      paymentsByMethod: [...byMethod].map(([mode, paise]) => ({ mode, amount: fromPaise(paise) })).sort((a, b) => b.amount - a.amount),
      invoices: bills.map((b) => ({
        billNo: b.billNo,
        date: dayString(b.billDate),
        customer: b.customerName,
        jobs: b.entryCount,
        amount: fromPaise(toPaise(b.totalAmount)),
        status: billAlloc.get(b.id)?.payStatus ?? b.status,
      })),
      expenses: expenses.map((x) => ({
        date: dayString(x.expenseDate),
        title: x.title,
        vendor: x.vendor,
        category: x.category,
        mode: x.mode,
        amount: fromPaise(toPaise(x.amount)),
      })),
      expensesByCategory: [...byCategory].map(([category, paise]) => ({ category, amount: fromPaise(paise) })).sort((a, b) => b.amount - a.amount),
      balances,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
