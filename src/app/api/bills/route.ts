import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, HttpError, parsePagination, toNum, zDay } from "@/lib/api-utils";
import { formatDay, parseDay, todayIST } from "@/lib/dates";
import { allocationsForCustomers, serializeBill } from "@/lib/billing";
import { logAudit } from "@/lib/audit";
import { BEGINNING_DAY } from "@/lib/rates";
import { billNoLabel, fmtMoney, jobNoLabel } from "@/lib/money";
import { getBusiness } from "@/lib/business";

const createSchema = z.object({
  customerId: z.string().min(1),
  /** Preferred: exactly which jobs go on this invoice (one or many). */
  entryIds: z.array(z.string().min(1)).min(1, "Select at least one job").max(500).optional(),
  /** Old way: every unbilled job in a date range. */
  fromDate: zDay.optional(),
  toDate: zDay.optional(),
  billDate: zDay.optional(),
  notes: z.string().max(500).optional().nullable(),
});

export async function GET(req: NextRequest) {
  try {
    await requireAuth();
    const sp = req.nextUrl.searchParams;
    const { page, pageSize, skip, search } = parsePagination(sp);
    const where: Prisma.BillWhereInput = {};
    const customerId = sp.get("customerId");
    if (customerId) where.customerId = customerId;
    if (sp.get("includeCancelled") !== "true") where.status = "ACTIVE";
    if (search) {
      const n = Number.parseInt(search.replace(/\D/g, ""), 10);
      where.OR = [
        { customerName: { contains: search, mode: "insensitive" } },
        ...(Number.isFinite(n) ? [{ billNo: n }] : []),
      ];
    }

    const [bills, total] = await Promise.all([
      prisma.bill.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: [{ billDate: "desc" }, { billNo: "desc" }],
      }),
      prisma.bill.count({ where }),
    ]);
    const alloc = await allocationsForCustomers(prisma, [...new Set(bills.map((b) => b.customerId))]);

    return NextResponse.json({
      items: bills.map((b) => serializeBill(b, alloc.get(b.id))),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * Create a bill from the customer's UNBILLED entries between fromDate and toDate.
 * Those entries are locked to this bill, so the bill can never silently change.
 */
export async function POST(req: NextRequest) {
  try {
    const session = await requireAuth();
    const parsed = createSchema.parse(await req.json());
    const byJobs = !!parsed.entryIds;
    if (!byJobs && (!parsed.fromDate || !parsed.toDate)) throw new HttpError(400, "Select the jobs to invoice.");
    if (!byJobs && parsed.fromDate! > parsed.toDate!) throw new HttpError(400, "From date is after To date");
    const ids = [...new Set(parsed.entryIds ?? [])];

    const bill = await prisma.$transaction(
      async (tx) => {
        const customer = await tx.customer.findUnique({ where: { id: parsed.customerId } });
        if (!customer) throw new HttpError(404, "Customer not found");

        const select = { id: true, jobNo: true, customerId: true, billId: true, totalAmount: true, sheetPages: true, entryDate: true };
        let entries;
        if (byJobs) {
          entries = await tx.dataEntry.findMany({ where: { id: { in: ids } }, select });
          if (entries.length !== ids.length) throw new HttpError(404, "Some selected jobs no longer exist.");
          const other = entries.find((e) => e.customerId !== customer.id);
          if (other) throw new HttpError(400, `${jobNoLabel(other.jobNo)} belongs to another customer.`);
          const done = entries.find((e) => e.billId);
          if (done) throw new HttpError(409, `${jobNoLabel(done.jobNo)} is already on another invoice.`);
        } else {
          const fromD = parseDay(parsed.fromDate!);
          const toD = parseDay(parsed.toDate!);
          entries = await tx.dataEntry.findMany({
            where: { customerId: customer.id, billId: null, entryDate: { gte: fromD, lte: toD } },
            select,
          });
          if (entries.length === 0) {
            throw new HttpError(400, `No unbilled jobs for ${customer.name} between ${formatDay(fromD)} and ${formatDay(toD)}.`);
          }
        }
        const { gstRate } = await getBusiness(tx);
        const times = entries.map((e) => e.entryDate.getTime());
        const totalPaise = entries.reduce((s, e) => s + Math.round(toNum(e.totalAmount) * 100), 0);

        const created = await tx.bill.create({
          data: {
            customerId: customer.id,
            customerName: customer.name,
            billDate: parseDay(parsed.billDate ?? todayIST()),
            // Period = first to last job date actually on the invoice
            fromDate: byJobs || parsed.fromDate === BEGINNING_DAY ? new Date(Math.min(...times)) : parseDay(parsed.fromDate!),
            toDate: byJobs ? new Date(Math.max(...times)) : parseDay(parsed.toDate!),
            totalPages: entries.reduce((s, e) => s + e.sheetPages, 0),
            totalAmount: totalPaise / 100,
            gstRate,
            entryCount: entries.length,
            notes: parsed.notes?.trim() || null,
            createdById: session.userId,
          },
        });

        // Claim the entries only if still unbilled (protects against double-click / two users).
        const claimed = await tx.dataEntry.updateMany({
          where: { id: { in: entries.map((e) => e.id) }, billId: null },
          data: { billId: created.id },
        });
        if (claimed.count !== entries.length) {
          throw new HttpError(409, "Some jobs were invoiced by someone else just now. Please try again.");
        }

        await logAudit(
          tx,
          session,
          "CREATE",
          "Bill",
          created.id,
          `Invoice ${billNoLabel(created.billNo)} for ${customer.name}: ${entries.map((e) => jobNoLabel(e.jobNo)).join(", ")} — ${fmtMoney(totalPaise / 100)}`
        );
        return created;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );

    const alloc = await allocationsForCustomers(prisma, [bill.customerId]);
    return NextResponse.json({ item: serializeBill(bill, alloc.get(bill.id)) }, { status: 201 });
  } catch (error) {
    if (typeof error === "object" && error && "code" in error && (error as { code: string }).code === "P2034") {
      return NextResponse.json({ error: "Another bill was being created at the same time. Please try again." }, { status: 409 });
    }
    return handleApiError(error);
  }
}
