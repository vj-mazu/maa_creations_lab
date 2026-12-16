import { NextRequest, NextResponse } from "next/server";
import { PaymentMode, Prisma } from "@prisma/client";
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
import { assertJobNoFree, buildEntryData, entryFilterSql, entryInclude, entryWhere, readEntryFilters, serializeEntry } from "@/lib/entries";
import { logAudit } from "@/lib/audit";
import { allCustomers, allocCte, assertWithinJobPending, inCustomers, jobAllocationsForCustomers, toAlloc, type JobAlloc } from "@/lib/billing";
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
    const f = readEntryFilters(sp, search);
    const status = sp.get("status"); // PAID | PARTIAL | PENDING (payment status of the job)
    // date, time entered, then id: a total order, so no job is ever repeated or skipped between pages
    const orderBy = [{ entryDate: "desc" as const }, { createdAt: "desc" as const }, { id: "desc" as const }];

    let items;
    let total: number;
    let alloc: Map<string, JobAlloc>;
    let summary: { totalAmount: number; sheetPages: number; coverPageQty: number; specialSheetQty: number };

    if (status === "PAID" || status === "PARTIAL" || status === "PENDING") {
      // Payment status is worked out in the database for EVERY matching job (no cap), then paged.
      const cond = await entryFilterSql(prisma, f, "d");
      const scope = f.customerId
        ? inCustomers([f.customerId])
        : f.from || f.to || f.billed || f.billId || f.search
          ? (c: string) => Prisma.sql`${Prisma.raw(c)} IN (SELECT d."customerId" FROM "DataEntry" d WHERE ${cond})`
          : allCustomers;
      const statusCond =
        status === "PAID"
          ? Prisma.sql`a.total - a.paid = 0`
          : status === "PARTIAL"
            ? Prisma.sql`a.paid > 0 AND a.total - a.paid <> 0`
            : Prisma.sql`a.paid = 0 AND a.total <> 0`;
      type Row = { id: string; total: unknown; paid: unknown; used: unknown; n: bigint; s_total: unknown; s_pages: bigint | null; s_cover: bigint | null; s_special: bigint | null };
      // big sorts/joins over every job: give this one query enough memory and hash joins
      const query = (limit: number, offset: number) =>
        prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL work_mem = '256MB'");
          await tx.$executeRawUnsafe("SET LOCAL enable_nestloop = off");
          return tx.$queryRaw<Row[]>(Prisma.sql`
          WITH ${allocCte(scope)},
          matched AS MATERIALIZED (
            SELECT d.id, d."entryDate", d."createdAt", d."totalAmount", d."sheetPages", d."coverPageQty", d."specialSheetQty", a.total, a.paid, a.used
            FROM "DataEntry" d JOIN alloc a ON a.id = d.id
            WHERE ${cond} AND ${statusCond}
          )
          SELECT id, total, paid, used, COUNT(*) OVER () AS n, SUM("totalAmount") OVER () AS s_total,
                 SUM("sheetPages") OVER () AS s_pages, SUM("coverPageQty") OVER () AS s_cover, SUM("specialSheetQty") OVER () AS s_special
          FROM matched ORDER BY "entryDate" DESC, "createdAt" DESC, id DESC LIMIT ${limit} OFFSET ${offset}`);
        }, { timeout: 300000, maxWait: 60000 });
      let rows = await query(pageSize, skip);
      let totals = rows[0];
      if (!totals && skip > 0) totals = (await query(1, 0))[0]; // page past the end: still report the real totals
      total = totals ? Number(totals.n) : 0;
      summary = {
        totalAmount: toNum(totals?.s_total),
        sheetPages: Number(totals?.s_pages ?? 0),
        coverPageQty: Number(totals?.s_cover ?? 0),
        specialSheetQty: Number(totals?.s_special ?? 0),
      };
      const found = await prisma.dataEntry.findMany({ where: { id: { in: rows.map((r) => r.id) } }, include: entryInclude });
      const byId = new Map(found.map((e) => [e.id, e]));
      items = rows.map((r) => byId.get(r.id)!).filter(Boolean);
      alloc = new Map(rows.map((r) => [r.id, toAlloc(r.total, r.paid, r.used)]));
      rows = [];
    } else {
      const where = await entryWhere(prisma, f);
      const [list, agg] = await Promise.all([
        prisma.dataEntry.findMany({ where, skip, take: pageSize, orderBy, include: entryInclude }),
        prisma.dataEntry.aggregate({ where, _count: true, _sum: { totalAmount: true, sheetPages: true, coverPageQty: true, specialSheetQty: true } }),
      ]);
      items = list;
      total = agg._count;
      summary = {
        totalAmount: toNum(agg._sum.totalAmount),
        sheetPages: agg._sum.sheetPages ?? 0,
        coverPageQty: agg._sum.coverPageQty ?? 0,
        specialSheetQty: agg._sum.specialSheetQty ?? 0,
      };
      alloc = await jobAllocationsForCustomers(
        prisma,
        [...new Set(items.map((e) => e.customerId))],
        items.map((e) => e.id)
      );
    }

    return NextResponse.json({
      items: items.map((e) => {
        const a = alloc.get(e.id);
        return { ...serializeEntry(e), paid: a?.paid ?? 0, pending: a?.pending ?? toNum(e.totalAmount), status: a?.status ?? "PENDING" };
      }),
      summary: { count: total, ...summary },
      total,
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
        await assertWithinJobPending(tx, customer.id, created.id, created.jobNo, amount);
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
