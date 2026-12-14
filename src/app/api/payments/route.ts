import { NextRequest, NextResponse } from "next/server";
import { PaymentMode, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, HttpError, parsePagination, readDayParam, toNum, zDay } from "@/lib/api-utils";
import { dayString, parseDay, todayIST } from "@/lib/dates";
import { dayText } from "@/lib/entries";
import { assertWithinJobPending } from "@/lib/billing";
import { logAudit } from "@/lib/audit";
import { escapeLike } from "@/lib/entries";
import { fmtMoney, jobNoLabel } from "@/lib/money";

const paymentSchema = z.object({
  customerId: z.string().min(1, "Customer is required"),
  paymentDate: zDay.optional(),
  amount: z.number().positive("Amount must be greater than 0").max(100_000_000),
  mode: z.nativeEnum(PaymentMode).default(PaymentMode.CASH),
  reference: z.string().max(120).optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
  /** optional: the job (album) this money was given for */
  entryId: z.string().optional().nullable(),
});

export async function GET(req: NextRequest) {
  try {
    await requireAuth();
    const sp = req.nextUrl.searchParams;
    const { page, pageSize, skip, search } = parsePagination(sp);
    const customerId = sp.get("customerId");
    const mode = sp.get("mode");
    const validMode = mode && (Object.values(PaymentMode) as string[]).includes(mode) ? (mode as PaymentMode) : null;
    const link = sp.get("link"); // "job" = paid for a job, "general" = not linked
    const from = readDayParam(sp, "from");
    const to = readDayParam(sp, "to");
    const include = { customer: { select: { id: true, name: true } }, createdBy: { select: { name: true } }, entry: { select: { jobNo: true } } } as const;
    const order = [{ paymentDate: "desc" as const }, { createdAt: "desc" as const }, { id: "desc" as const }];

    let items;
    let total: number;
    let totalAmount: number;
    if (search) {
      // Searching also looks at the job number of the linked job; plain SQL keeps that fast on huge tables.
      const ids = (await prisma.customer.findMany({ where: { name: { contains: search, mode: "insensitive" } }, select: { id: true } })).map((c) => c.id);
      const like = `%${escapeLike(search)}%`;
      const jobLike = `%${escapeLike(search.replace(/^\s*job\s*/i, ""))}%`;
      const conds: Prisma.Sql[] = [
        Prisma.sql`(${ids.length ? Prisma.sql`p."customerId" = ANY(${ids}::text[]) OR` : Prisma.empty}
          p.reference ILIKE ${like} OR p.notes ILIKE ${like}
          OR p."entryId" IN (SELECT e.id FROM "DataEntry" e WHERE e."jobNo" ILIKE ${jobLike}))`,
      ];
      if (customerId) conds.push(Prisma.sql`p."customerId" = ${customerId}`);
      if (validMode) conds.push(Prisma.sql`p.mode = ${validMode}::"PaymentMode"`);
      if (link === "job") conds.push(Prisma.sql`p."entryId" IS NOT NULL`);
      if (link === "general") conds.push(Prisma.sql`p."entryId" IS NULL`);
      if (from) conds.push(Prisma.sql`p."paymentDate" >= ${dayText(from)}::timestamp`);
      if (to) conds.push(Prisma.sql`p."paymentDate" <= ${dayText(to)}::timestamp`);
      const query = (limit: number, offset: number) =>
        prisma.$queryRaw<{ id: string; n: bigint; s: unknown }[]>(Prisma.sql`
          SELECT p.id, COUNT(*) OVER () AS n, SUM(p.amount) OVER () AS s FROM "Payment" p
          WHERE ${Prisma.join(conds, " AND ")}
          ORDER BY p."paymentDate" DESC, p."createdAt" DESC, p.id DESC LIMIT ${limit} OFFSET ${offset}`);
      const rows = await query(pageSize, skip);
      const t = rows[0] ?? (skip > 0 ? (await query(1, 0))[0] : undefined);
      total = t ? Number(t.n) : 0;
      totalAmount = toNum(t?.s);
      const found = await prisma.payment.findMany({ where: { id: { in: rows.map((r) => r.id) } }, include });
      const byId = new Map(found.map((p) => [p.id, p]));
      items = rows.map((r) => byId.get(r.id)!).filter(Boolean);
    } else {
      const where: Prisma.PaymentWhereInput = {};
      if (customerId) where.customerId = customerId;
      if (validMode) where.mode = validMode;
      if (link === "job") where.entryId = { not: null };
      if (link === "general") where.entryId = null;
      if (from || to) where.paymentDate = { ...(from ? { gte: parseDay(from) } : {}), ...(to ? { lte: parseDay(to) } : {}) };
      const [list, agg] = await Promise.all([
        prisma.payment.findMany({ where, skip, take: pageSize, orderBy: order, include }),
        prisma.payment.aggregate({ where, _sum: { amount: true }, _count: true }),
      ]);
      items = list;
      total = agg._count;
      totalAmount = toNum(agg._sum.amount);
    }

    return NextResponse.json({
      items: items.map(({ entry, ...p }) => ({ ...p, jobNo: entry?.jobNo ?? null, paymentDate: dayString(p.paymentDate), amount: toNum(p.amount) })),
      summary: { count: total, totalAmount },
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
    const parsed = paymentSchema.parse(await req.json());

    const payment = await prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findUnique({
        where: { id: parsed.customerId },
        select: { id: true, name: true },
      });
      if (!customer) throw new HttpError(404, "Customer not found");
      let job: { id: string; jobNo: string } | null = null;
      if (parsed.entryId) {
        const e = await tx.dataEntry.findUnique({ where: { id: parsed.entryId }, select: { id: true, jobNo: true, customerId: true } });
        if (!e) throw new HttpError(404, "Job not found");
        if (e.customerId !== customer.id) throw new HttpError(400, "That job belongs to another customer.");
        job = { id: e.id, jobNo: e.jobNo };
        await assertWithinJobPending(tx, customer.id, e.id, e.jobNo, parsed.amount);
      }
      const p = await tx.payment.create({
        data: {
          customerId: customer.id,
          paymentDate: parseDay(parsed.paymentDate ?? todayIST()),
          amount: Math.round(parsed.amount * 100) / 100,
          mode: parsed.mode,
          reference: parsed.reference?.trim() || null,
          notes: parsed.notes?.trim() || (job ? `For ${jobNoLabel(job.jobNo)}` : null),
          entryId: job?.id ?? null,
          createdById: session.userId,
        },
      });
      await logAudit(
        tx,
        session,
        "CREATE",
        "Payment",
        p.id,
        `Payment ${fmtMoney(toNum(p.amount))} (${p.mode}) from ${customer.name} on ${dayString(p.paymentDate)}${job ? ` for ${jobNoLabel(job.jobNo)}` : ""}`
      );
      return p;
    });

    return NextResponse.json(
      { item: { ...payment, paymentDate: dayString(payment.paymentDate), amount: toNum(payment.amount) } },
      { status: 201 }
    );
  } catch (error) {
    return handleApiError(error);
  }
}
