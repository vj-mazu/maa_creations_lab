import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, toNum } from "@/lib/api-utils";
import { dayString, parseDay, startOfMonth, todayIST } from "@/lib/dates";
import { jobAllocationsForCustomers } from "@/lib/billing";
import { balanceOverview } from "@/lib/balances";
import { entryInclude, serializeEntry } from "@/lib/entries";

export async function GET() {
  try {
    await requireAuth();
    const today = todayIST();
    const todayD = parseDay(today);
    const monthD = parseDay(startOfMonth(today));

    const [customerCount, todayAgg, monthAgg, monthPay, todayPay, monthExp, overview, recentEntries, recentPayments] =
      await Promise.all([
        prisma.customer.count({ where: { isActive: true } }),
        prisma.dataEntry.aggregate({ where: { entryDate: todayD }, _sum: { totalAmount: true, sheetPages: true }, _count: true }),
        prisma.dataEntry.aggregate({ where: { entryDate: { gte: monthD } }, _sum: { totalAmount: true, sheetPages: true }, _count: true }),
        prisma.payment.aggregate({ where: { paymentDate: { gte: monthD } }, _sum: { amount: true } }),
        prisma.payment.aggregate({ where: { paymentDate: todayD }, _sum: { amount: true } }),
        prisma.expenditure.aggregate({ where: { expenseDate: { gte: monthD } }, _sum: { amount: true } }),
        balanceOverview(prisma, 5),
        prisma.dataEntry.findMany({
          take: 8,
          orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
          include: entryInclude,
        }),
        prisma.payment.findMany({
          take: 8,
          orderBy: [{ paymentDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
          include: { customer: { select: { id: true, name: true } }, entry: { select: { jobNo: true } } },
        }),
      ]);
    const alloc = await jobAllocationsForCustomers(prisma, [...new Set(recentEntries.map((e) => e.customerId))], recentEntries.map((e) => e.id));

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
        outstanding: overview.outstanding,
        advance: overview.advance,
        unbilled: overview.unbilled,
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
      topDue: overview.topDue,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
