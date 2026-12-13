import { NextRequest, NextResponse } from "next/server";
import { PaymentMode } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import {
  handleApiError,
  HttpError,
  parsePagination,
  toNum,
  zDay,
} from "@/lib/api-utils";
import { parseDay } from "@/lib/dates";
import { assertJobNoFree, buildEntryData, buildEntryWhere, entryInclude, serializeEntry } from "@/lib/entries";
import { logAudit } from "@/lib/audit";
import { jobAllocationsForCustomers, type JobAlloc } from "@/lib/billing";
import { fmtMoney, jobNoLabel } from "@/lib/money";

const entrySchema = z.object({
  /** the customer's job / album number, typed by the user */
  jobNo: z.string().trim().min(1, "Job number is required").max(40),
  entryDate: zDay,
  customerId: z.string().min(1, "Customer is required"),
  sheetId: z.string().optional().nullable(),
  sheetPages: z.number().int().min(0).default(0),
  coverPageId: z.string().optional().nullable(),
  coverPageQty: z.number().int().min(0).default(0),
  specialSheetId: z.string().optional().nullable(),
  specialSheetQty: z.number().int().min(0).default(0),
  notes: z.string().max(500).optional().nullable(),
  /** Money the customer gave up-front for this job. Saved as a normal payment. */
  advance: z
    .object({
      amount: z.number().positive("Advance must be more than 0").max(100_000_000),
      mode: z.nativeEnum(PaymentMode).default(PaymentMode.CASH),
      reference: z.string().max(120).optional().nullable(),
    })
    .optional()
    .nullable(),
});

export async function GET(req: NextRequest) {
  try {
    await requireAuth();
    const sp = req.nextUrl.searchParams;
    const { page, pageSize, skip, search } = parsePagination(sp);
    const where = buildEntryWhere(sp, search);
    const status = sp.get("status"); // PAID | PARTIAL | PENDING (payment status of the job)
    const orderBy = [{ entryDate: "desc" as const }, { createdAt: "desc" as const }];

    let items;
    let total: number;
    let alloc: Map<string, JobAlloc>;
    let matchedIds: string[] | null = null; // every job matching the payment-status filter (all pages)
    let capped = false;
    if (status === "PAID" || status === "PARTIAL" || status === "PENDING") {
      // Payment status is calculated, so filter in memory (capped).
      const all = await prisma.dataEntry.findMany({ where, orderBy, take: 5001, select: { id: true, customerId: true } });
      capped = all.length > 5000;
      if (capped) all.pop();
      alloc = await jobAllocationsForCustomers(prisma, [...new Set(all.map((e) => e.customerId))]);
      const ids = all.filter((e) => alloc.get(e.id)?.status === status).map((e) => e.id);
      matchedIds = ids;
      total = ids.length;
      const pageIds = ids.slice(skip, skip + pageSize);
      const rows = await prisma.dataEntry.findMany({ where: { id: { in: pageIds } }, include: entryInclude });
      items = pageIds.map((id) => rows.find((r) => r.id === id)!).filter(Boolean);
    } else {
      [items, total] = await Promise.all([
        prisma.dataEntry.findMany({ where, skip, take: pageSize, orderBy, include: entryInclude }),
        prisma.dataEntry.count({ where }),
      ]);
      alloc = await jobAllocationsForCustomers(prisma, [...new Set(items.map((e) => e.customerId))]);
    }

    const agg = await prisma.dataEntry.aggregate({
      where: matchedIds ? { id: { in: matchedIds } } : where,
      _sum: { totalAmount: true, sheetPages: true, coverPageQty: true, specialSheetQty: true },
    });

    return NextResponse.json({
      items: items.map((e) => {
        const a = alloc.get(e.id);
        return { ...serializeEntry(e), paid: a?.paid ?? 0, pending: a?.pending ?? toNum(e.totalAmount), status: a?.status ?? "PENDING" };
      }),
      summary: {
        count: total,
        totalAmount: toNum(agg._sum.totalAmount),
        sheetPages: agg._sum.sheetPages ?? 0,
        coverPageQty: agg._sum.coverPageQty ?? 0,
        specialSheetQty: agg._sum.specialSheetQty ?? 0,
      },
      total,
      /** true when a payment-status filter looked at only the newest 5000 jobs */
      capped,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireAuth();
    const parsed = entrySchema.parse(await req.json());

    const entry = await prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findUnique({
        where: { id: parsed.customerId },
        select: { id: true, name: true, isActive: true },
      });
      if (!customer) throw new HttpError(404, "Customer not found");
      if (!customer.isActive) throw new HttpError(400, `${customer.name} is inactive.`);

      const data = await buildEntryData(
        tx,
        {
          customerId: customer.id,
          entryDate: parseDay(parsed.entryDate),
          sheetId: parsed.sheetId || null,
          sheetPages: parsed.sheetPages,
          coverPageId: parsed.coverPageId || null,
          coverPageQty: parsed.coverPageQty,
          specialSheetId: parsed.specialSheetId || null,
          specialSheetQty: parsed.specialSheetQty,
          notes: parsed.notes?.trim() || null,
        },
        null
      );
      await assertJobNoFree(tx, customer.id, parsed.jobNo, null);
      const created = await tx.dataEntry.create({
        data: { ...data, jobNo: parsed.jobNo, createdById: session.userId },
        include: entryInclude,
      });
      await logAudit(
        tx,
        session,
        "CREATE",
        "Entry",
        created.id,
        `Added ${jobNoLabel(created.jobNo)} for ${customer.name} on ${parsed.entryDate}: ${fmtMoney(toNum(created.totalAmount))}`
      );
      if (parsed.advance) {
        const amount = Math.round(parsed.advance.amount * 100) / 100;
        const pay = await tx.payment.create({
          data: {
            customerId: customer.id,
            paymentDate: parseDay(parsed.entryDate),
            amount,
            mode: parsed.advance.mode,
            reference: parsed.advance.reference?.trim() || null,
            notes: `Advance for ${jobNoLabel(created.jobNo)}`,
            entryId: created.id,
            createdById: session.userId,
          },
        });
        await logAudit(
          tx,
          session,
          "CREATE",
          "Payment",
          pay.id,
          `Advance ${fmtMoney(amount)} (${pay.mode}) from ${customer.name} for ${jobNoLabel(created.jobNo)}`
        );
        return tx.dataEntry.findUniqueOrThrow({ where: { id: created.id }, include: entryInclude });
      }
      return created;
    });

    return NextResponse.json({ item: serializeEntry(entry) }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
