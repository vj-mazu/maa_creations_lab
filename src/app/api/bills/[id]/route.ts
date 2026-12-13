import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, HttpError } from "@/lib/api-utils";
import { customerTotals, invoiceAllocation, jobAllocationsForCustomers, serializeBill } from "@/lib/billing";
import { entryLines, serializeEntry } from "@/lib/entries";
import { getBusiness } from "@/lib/business";

/** Bill with its locked entries, payment status and the customer's overall balance. */
export async function GET(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAuth();
    const { id } = await context.params;
    const bill = await prisma.bill.findUnique({
      where: { id },
      include: {
        customer: true,
        entries: { orderBy: [{ entryDate: "asc" }, { createdAt: "asc" }, { id: "asc" }], include: { advances: { select: { amount: true } } } },
        createdBy: { select: { name: true } },
      },
    });
    if (!bill) throw new HttpError(404, "Bill not found");

    const [jobs, totals, business] = await Promise.all([
      jobAllocationsForCustomers(prisma, [bill.customerId], bill.entries.map((e) => e.id)),
      customerTotals(prisma, bill.customerId),
      getBusiness(prisma),
    ]);

    const entries = bill.entries.map((e) => {
      const s = serializeEntry(e);
      const j = jobs.get(e.id);
      return { id: s.id, jobNo: e.jobNo, advance: j?.linked ?? 0, paid: j?.paid ?? 0, pending: j?.pending ?? s.totalAmount, entryDate: s.entryDate, notes: s.notes, totalAmount: s.totalAmount, lines: entryLines(s) };
    });

    return NextResponse.json({
      item: {
        ...serializeBill(bill, invoiceAllocation(bill, bill.entries.map((e) => e.id), jobs)),
        createdByName: bill.createdBy?.name ?? null,
        customer: {
          id: bill.customer.id,
          name: bill.customerName, // name as it was when billed
          phone: bill.customer.phone,
          email: bill.customer.email,
          address: bill.customer.address,
          gstNumber: bill.customer.gstNumber,
        },
        entries,
        business,
        customerBalance: totals.balance,
        customerUnbilled: totals.unbilledAmount,
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
