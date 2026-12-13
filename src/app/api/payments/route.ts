import { NextRequest, NextResponse } from "next/server";
import { PaymentMode, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, HttpError, parsePagination, readDayParam, toNum, zDay } from "@/lib/api-utils";
import { dayString, parseDay, todayIST } from "@/lib/dates";
import { logAudit } from "@/lib/audit";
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
    const where: Prisma.PaymentWhereInput = {};
    const customerId = sp.get("customerId");
    if (customerId) where.customerId = customerId;
    const mode = sp.get("mode");
    if (mode && (Object.values(PaymentMode) as string[]).includes(mode)) where.mode = mode as PaymentMode;
    const link = sp.get("link"); // "job" = paid for a job, "general" = not linked
    if (link === "job") where.entryId = { not: null };
    if (link === "general") where.entryId = null;
    if (search) {
      const job = search.replace(/^\s*job\s*/i, "");
      where.OR = [
        { customer: { name: { contains: search, mode: "insensitive" } } },
        { reference: { contains: search, mode: "insensitive" } },
        { notes: { contains: search, mode: "insensitive" } },
        ...(job ? [{ entry: { jobNo: { contains: job, mode: "insensitive" as const } } }] : []),
      ];
    }
    const from = readDayParam(sp, "from");
    const to = readDayParam(sp, "to");
    if (from || to) {
      where.paymentDate = { ...(from ? { gte: parseDay(from) } : {}), ...(to ? { lte: parseDay(to) } : {}) };
    }

    const [items, agg] = await Promise.all([
      prisma.payment.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: [{ paymentDate: "desc" }, { createdAt: "desc" }],
        include: { customer: { select: { id: true, name: true } }, createdBy: { select: { name: true } }, entry: { select: { jobNo: true } } },
      }),
      prisma.payment.aggregate({ where, _sum: { amount: true }, _count: true }),
    ]);

    const total = agg._count;
    return NextResponse.json({
      items: items.map(({ entry, ...p }) => ({ ...p, jobNo: entry?.jobNo ?? null, paymentDate: dayString(p.paymentDate), amount: toNum(p.amount) })),
      summary: { count: total, totalAmount: toNum(agg._sum.amount) },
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
