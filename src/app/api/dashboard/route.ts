import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, toNum } from "@/lib/api-utils";
import { dayString, parseDay, startOfMonth, todayIST } from "@/lib/dates";
import { jobAllocationsForCustomers } from "@/lib/billing";
import { entryInclude, serializeEntry } from "@/lib/entries";

export async function GET() {
  try {
    await requireAuth();
    const today = todayIST();
    const todayD = parseDay(today);
    const monthD = parseDay(startOfMonth(today));

    const [customerCount, todayAgg, monthAgg, monthPay, todayPay, monthExp, balances, recentEntries, topDue, recentPayments] =
      await Promise.all([
        prisma.customer.count({ where: { isActive: true } }),
        prisma.dataEntry.aggregate({ where: { entryDate: todayD }, _sum: { totalAmount: true, sheetPages: true }, _count: true }),
        prisma.dataEntry.aggregate({ where: { entryDate: { gte: monthD } }, _sum: { totalAmount: true, sheetPages: true }, _count: true }),
        prisma.payment.aggregate({ where: { paymentDate: { gte: monthD } }, _sum: { amount: true } }),
        prisma.payment.aggregate({ where: { paymentDate: todayD }, _sum: { amount: true } }),
        prisma.expenditure.aggregate({ where: { expenseDate: { gte: monthD } }, _sum: { amount: true } }),
        prisma.$queryRaw<{ outstanding: Prisma.Decimal | null; advance: Prisma.Decimal | null; unbilled: Prisma.Decimal | null }[]>`
          WITH b AS (
            SELECT c.id,
              COALESCE((SELECT SUM("totalAmount") FROM "DataEntry" d WHERE d."customerId" = c.id), 0)
              - COALESCE((SELECT SUM(amount) FROM "Payment" p WHERE p."customerId" = c.id), 0) AS balance
            FROM "Customer" c
          )
          SELECT SUM(CASE WHEN balance > 0 THEN balance ELSE 0 END) AS outstanding,
                 SUM(CASE WHEN balance < 0 THEN -balance ELSE 0 END) AS advance,
                 (SELECT SUM("totalAmount") FROM "DataEntry" WHERE "billId" IS NULL) AS unbilled
          FROM b`,
        prisma.dataEntry.findMany({
          take: 8,
          orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }],
          include: entryInclude,
        }),
        prisma.$queryRaw<{ id: string; name: string; phone: string | null; balance: Prisma.Decimal }[]>`
          SELECT c.id, c.name, c.phone,
            COALESCE((SELECT SUM("totalAmount") FROM "DataEntry" d WHERE d."customerId" = c.id), 0)
            - COALESCE((SELECT SUM(amount) FROM "Payment" p WHERE p."customerId" = c.id), 0) AS balance
          FROM "Customer" c
          ORDER BY balance DESC
          LIMIT 5`,
        prisma.payment.findMany({
          take: 8,
          orderBy: [{ paymentDate: "desc" }, { createdAt: "desc" }],
          include: { customer: { select: { id: true, name: true } }, entry: { select: { jobNo: true } } },
        }),
      ]);
    const alloc = await jobAllocationsForCustomers(prisma, [...new Set(recentEntries.map((e) => e.customerId))]);

    const b = balances[0];
    const monthReceived = toNum(monthPay._sum.amount);
    const monthExpenditure = toNum(monthExp._sum.amount);
    return NextResponse.json({
      today,
      kpis: {
        customerCount,
        todayWork: toNum(todayAgg._sum.totalAmount),
        todayPages: todayAgg._sum.sheetPages ?? 0,
        todayEntries: todayAgg._count,
        todayReceived: toNum(todayPay._sum.amount),
        monthWork: toNum(monthAgg._sum.totalAmount),
        monthPages: monthAgg._sum.sheetPages ?? 0,
        monthReceived,
        monthExpenditure,
        monthNetCash: Math.round((monthReceived - monthExpenditure) * 100) / 100,
        outstanding: toNum(b?.outstanding),
        advance: toNum(b?.advance),
        unbilled: toNum(b?.unbilled),
      },
      recentEntries: recentEntries.map((e) => {
        const a = alloc.get(e.id);
        return { ...serializeEntry(e), paid: a?.paid ?? 0, pending: a?.pending ?? toNum(e.totalAmount), status: a?.status ?? "PENDING" };
      }),
      recentPayments: recentPayments.map((p) => ({
        id: p.id,
        paymentDate: dayString(p.paymentDate),
        amount: toNum(p.amount),
        mode: p.mode,
        jobNo: p.entry?.jobNo ?? null,
        customer: p.customer,
      })),
      topDue: topDue
        .map((c) => ({ id: c.id, name: c.name, phone: c.phone, balance: toNum(c.balance) }))
        .filter((c) => c.balance > 0),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
