import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, HttpError, readDayParam, toNum } from "@/lib/api-utils";
import { dayString, parseDay } from "@/lib/dates";
import { entryLines, serializeEntry } from "@/lib/entries";
import { billNoLabel, fromPaise, jobNoLabel, toPaise } from "@/lib/money";
import { getBusiness } from "@/lib/business";

/**
 * Statement of account for a date range:
 * opening balance + work done (debit) − payments (credit) = closing balance.
 */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAuth();
    const { id } = await context.params;
    const sp = req.nextUrl.searchParams;
    const from = readDayParam(sp, "from");
    const to = readDayParam(sp, "to");
    if (from && to && from > to) throw new HttpError(400, "From date is after To date");

    const customer = await prisma.customer.findUnique({ where: { id } });
    if (!customer) throw new HttpError(404, "Customer not found");

    const fromD = from ? parseDay(from) : undefined;
    const toD = to ? parseDay(to) : undefined;
    const range = { ...(fromD ? { gte: fromD } : {}), ...(toD ? { lte: toD } : {}) };

    const [openE, openP, entries, payments] = await Promise.all([
      fromD
        ? prisma.dataEntry.aggregate({ where: { customerId: id, entryDate: { lt: fromD } }, _sum: { totalAmount: true } })
        : null,
      fromD
        ? prisma.payment.aggregate({ where: { customerId: id, paymentDate: { lt: fromD } }, _sum: { amount: true } })
        : null,
      prisma.dataEntry.findMany({
        where: { customerId: id, entryDate: range },
        orderBy: [{ entryDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        include: { bill: { select: { billNo: true } } },
      }),
      prisma.payment.findMany({
        where: { customerId: id, paymentDate: range },
        orderBy: [{ paymentDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        include: { entry: { select: { jobNo: true } } },
      }),
    ]);

    const openingPaise = toPaise(toNum(openE?._sum.totalAmount)) - toPaise(toNum(openP?._sum.amount));

    type Row = {
      type: "WORK" | "PAYMENT";
      id: string;
      date: string;
      createdAt: Date;
      description: string;
      lines?: ReturnType<typeof entryLines>;
      billNo?: string | null;
      jobNo?: string | null;
      debit: number;
      credit: number;
      balance: number;
      notes?: string | null;
      mode?: string;
      reference?: string | null;
    };

    const rows: Row[] = [
      ...entries.map((e) => {
        const s = serializeEntry(e);
        const lines = entryLines(s);
        return {
          type: "WORK" as const,
          id: e.id,
          date: dayString(e.entryDate),
          createdAt: e.createdAt,
          description: lines.map((l) => `${l.name} × ${l.qty}`).join(", "),
          lines,
          billNo: e.bill ? billNoLabel(e.bill.billNo) : null,
          jobNo: jobNoLabel(e.jobNo),
          debit: s.totalAmount,
          credit: 0,
          balance: 0,
          notes: e.notes,
        };
      }),
      ...payments.map((p) => ({
        type: "PAYMENT" as const,
        id: p.id,
        date: dayString(p.paymentDate),
        createdAt: p.createdAt,
        description: p.entry ? `Paid for ${jobNoLabel(p.entry.jobNo)} (${p.mode.replace("_", " ")})` : `Payment received (${p.mode.replace("_", " ")})`,
        jobNo: p.entry ? jobNoLabel(p.entry.jobNo) : null,
        debit: 0,
        credit: toNum(p.amount),
        balance: 0,
        notes: p.notes,
        mode: p.mode,
        reference: p.reference,
      })),
    ].sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (a.type === b.type ? 0 : a.type === "WORK" ? -1 : 1) ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );

    let run = openingPaise;
    let debit = 0;
    let credit = 0;
    for (const r of rows) {
      run += toPaise(r.debit) - toPaise(r.credit);
      debit += toPaise(r.debit);
      credit += toPaise(r.credit);
      r.balance = fromPaise(run);
    }

    return NextResponse.json({
      business: await getBusiness(prisma),
      customer: {
        id: customer.id,
        name: customer.name,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
        gstNumber: customer.gstNumber,
      },
      from: from ?? null,
      to: to ?? null,
      openingBalance: fromPaise(openingPaise),
      totalWork: fromPaise(debit),
      totalPayments: fromPaise(credit),
      closingBalance: fromPaise(run),
      rows,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
