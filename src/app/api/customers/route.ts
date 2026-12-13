import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, parsePagination, toNum, zDay } from "@/lib/api-utils";
import { parseDay, todayIST } from "@/lib/dates";
import { BEGINNING_DAY, resolveRates } from "@/lib/rates";
import { logAudit } from "@/lib/audit";

const rateItemSchema = z.object({
  masterItemId: z.string().min(1),
  rate: z.number().min(0).max(10_000_000),
});

const customerSchema = z.object({
  name: z.string().trim().min(1, "Customer name is required").max(150),
  phone: z.string().max(40).optional().nullable(),
  email: z.string().email().optional().or(z.literal("")).nullable(),
  address: z.string().max(300).optional().nullable(),
  gstNumber: z.string().max(40).optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
  rates: z.array(rateItemSchema).optional(),
  ratesEffectiveFrom: zDay.optional(),
});

interface Row {
  id: string;
  name: string;
  phone: string | null;
  isActive: boolean;
  createdAt: Date;
  billed: Prisma.Decimal;
  paid: Prisma.Decimal;
  balance: Prisma.Decimal;
  pages: bigint;
  unbilled: Prisma.Decimal;
  entry_count: bigint;
  payment_count: bigint;
  last_entry: Date | null;
  last_payment: Date | null;
  total_count: bigint;
}

const SORTS: Record<string, Prisma.Sql> = {
  balance: Prisma.sql`balance DESC, name ASC`,
  name: Prisma.sql`name ASC`,
  recent: Prisma.sql`GREATEST(COALESCE(last_entry, 'epoch'), COALESCE(last_payment, 'epoch')) DESC, name ASC`,
  newest: Prisma.sql`"createdAt" DESC`,
};

export async function GET(req: NextRequest) {
  try {
    await requireAuth();
    const sp = req.nextUrl.searchParams;
    const { page, pageSize, skip, search } = parsePagination(sp);

    // Lightweight list for pickers: id, name, phone only.
    if (sp.get("all") === "true") {
      const items = await prisma.customer.findMany({
        where: sp.get("includeInactive") === "true" ? {} : { isActive: true },
        orderBy: { name: "asc" },
        select: { id: true, name: true, phone: true, isActive: true },
      });
      return NextResponse.json({ items, total: items.length });
    }

    const status = sp.get("status") || "all"; // all | pending | advance | settled | inactive
    const sort = SORTS[sp.get("sort") || "name"] ?? SORTS.name;
    const like = `%${search}%`;

    const conds: Prisma.Sql[] = [];
    if (search) {
      conds.push(Prisma.sql`(c.name ILIKE ${like} OR c.phone ILIKE ${like} OR c.email ILIKE ${like})`);
    }
    if (status === "inactive") conds.push(Prisma.sql`c."isActive" = false`);
    else if (sp.get("includeInactive") !== "true") conds.push(Prisma.sql`c."isActive" = true`);
    const whereSql = conds.length ? Prisma.sql`WHERE ${Prisma.join(conds, " AND ")}` : Prisma.empty;

    const statusSql =
      status === "pending"
        ? Prisma.sql`WHERE balance > 0`
        : status === "advance"
          ? Prisma.sql`WHERE balance < 0`
          : status === "settled"
            ? Prisma.sql`WHERE balance = 0`
            : Prisma.empty;

    const rows = await prisma.$queryRaw<Row[]>`
      WITH e AS (
        SELECT "customerId",
               SUM("totalAmount") AS billed,
               SUM("sheetPages") AS pages,
               SUM(CASE WHEN "billId" IS NULL THEN "totalAmount" ELSE 0 END) AS unbilled,
               COUNT(*) AS entry_count,
               MAX("entryDate") AS last_entry
        FROM "DataEntry" GROUP BY "customerId"
      ),
      p AS (
        SELECT "customerId", SUM(amount) AS paid, COUNT(*) AS payment_count, MAX("paymentDate") AS last_payment
        FROM "Payment" GROUP BY "customerId"
      ),
      t AS (
        SELECT c.id, c.name, c.phone, c."isActive", c."createdAt",
               COALESCE(e.billed, 0) AS billed,
               COALESCE(p.paid, 0) AS paid,
               COALESCE(e.billed, 0) - COALESCE(p.paid, 0) AS balance,
               COALESCE(e.pages, 0) AS pages,
               COALESCE(e.unbilled, 0) AS unbilled,
               COALESCE(e.entry_count, 0) AS entry_count,
               COALESCE(p.payment_count, 0) AS payment_count,
               e.last_entry, p.last_payment
        FROM "Customer" c
        LEFT JOIN e ON e."customerId" = c.id
        LEFT JOIN p ON p."customerId" = c.id
        ${whereSql}
      )
      SELECT *, COUNT(*) OVER() AS total_count FROM t
      ${statusSql}
      ORDER BY ${sort}
      LIMIT ${pageSize} OFFSET ${skip}`;

    const total = rows.length ? Number(rows[0].total_count) : 0;

    // Current rates (as of today) for the customers on this page
    const today = parseDay(todayIST());
    const rateRows = rows.length
      ? await prisma.customerRate.findMany({
          where: { customerId: { in: rows.map((r) => r.id) }, effectiveFrom: { lte: today } },
          orderBy: [{ effectiveFrom: "desc" }],
          include: { masterItem: { select: { id: true, name: true, category: true } } },
        })
      : [];
    const currentRates = new Map<string, { masterItemId: string; name: string; category: string; rate: number }[]>();
    const seen = new Set<string>();
    for (const r of rateRows) {
      const key = `${r.customerId}:${r.masterItemId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const list = currentRates.get(r.customerId) ?? [];
      list.push({ masterItemId: r.masterItemId, name: r.masterItem.name, category: r.masterItem.category, rate: toNum(r.rate) });
      currentRates.set(r.customerId, list);
    }

    // Overall summary (all active customers) for the balance screen header
    const [summary] = await prisma.$queryRaw<
      { outstanding: Prisma.Decimal | null; advance: Prisma.Decimal | null; unbilled: Prisma.Decimal | null; pending_count: bigint }[]
    >`
      WITH b AS (
        SELECT c.id,
          COALESCE((SELECT SUM("totalAmount") FROM "DataEntry" d WHERE d."customerId" = c.id), 0)
          - COALESCE((SELECT SUM(amount) FROM "Payment" p WHERE p."customerId" = c.id), 0) AS balance
        FROM "Customer" c
      )
      SELECT
        SUM(CASE WHEN balance > 0 THEN balance ELSE 0 END) AS outstanding,
        SUM(CASE WHEN balance < 0 THEN -balance ELSE 0 END) AS advance,
        (SELECT SUM("totalAmount") FROM "DataEntry" WHERE "billId" IS NULL) AS unbilled,
        COUNT(*) FILTER (WHERE balance > 0) AS pending_count
      FROM b`;

    return NextResponse.json({
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        phone: r.phone,
        isActive: r.isActive,
        createdAt: r.createdAt,
        totalPages: Number(r.pages),
        totalBilled: toNum(r.billed),
        totalPaid: toNum(r.paid),
        balance: toNum(r.balance),
        unbilledAmount: toNum(r.unbilled),
        entryCount: Number(r.entry_count),
        paymentCount: Number(r.payment_count),
        lastEntry: r.last_entry,
        lastPayment: r.last_payment,
        rates: (currentRates.get(r.id) ?? []).sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)),
      })),
      summary: {
        outstanding: toNum(summary?.outstanding),
        advance: toNum(summary?.advance),
        unbilled: toNum(summary?.unbilled),
        pendingCount: Number(summary?.pending_count ?? 0),
      },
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
    const parsed = customerSchema.parse(await req.json());
    const effectiveFrom = parseDay(parsed.ratesEffectiveFrom ?? BEGINNING_DAY);

    const customer = await prisma.$transaction(async (tx) => {
      const created = await tx.customer.create({
        data: {
          name: parsed.name.trim(),
          phone: parsed.phone?.trim() || null,
          email: parsed.email?.trim() || null,
          address: parsed.address?.trim() || null,
          gstNumber: parsed.gstNumber?.trim() || null,
          notes: parsed.notes?.trim() || null,
        },
      });
      if (parsed.rates && parsed.rates.length > 0) {
        await tx.customerRate.createMany({
          data: parsed.rates.map((r) => ({
            customerId: created.id,
            masterItemId: r.masterItemId,
            rate: r.rate,
            effectiveFrom,
          })),
        });
      }
      await logAudit(tx, session, "CREATE", "Customer", created.id, `Created customer ${created.name}`, {
        rates: parsed.rates ?? [],
      });
      return created;
    });

    const rates = await resolveRates(prisma, customer.id, parseDay(todayIST()));
    return NextResponse.json(
      { item: { ...customer, rates: [...rates].map(([masterItemId, r]) => ({ masterItemId, rate: r.rate })) } },
      { status: 201 }
    );
  } catch (error) {
    return handleApiError(error);
  }
}
