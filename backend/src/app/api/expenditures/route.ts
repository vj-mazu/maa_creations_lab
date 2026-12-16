import { NextRequest, NextResponse } from "next/server";
import { PaymentMode } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, parsePagination, readDayParam, toNum, zDay } from "@/lib/api-utils";
import { parseDay, todayIST } from "@/lib/dates";
import { logAudit } from "@/lib/audit";
import { fmtMoney } from "@/lib/money";

const expenditureSchema = z.object({
  expenseDate: zDay.optional(),
  title: z.string().trim().min(1, "Title is required").max(180),
  category: z.string().trim().min(1, "Category is required").max(80),
  amount: z.number().positive("Amount must be greater than 0").max(100_000_000),
  mode: z.nativeEnum(PaymentMode).default(PaymentMode.CASH),
  vendor: z.string().max(150).optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
});

export async function GET(req: NextRequest) {
  try {
    await requireAuth();
    const sp = req.nextUrl.searchParams;
    const category = sp.get("category") || undefined;
    const from = readDayParam(sp, "from");
    const to = readDayParam(sp, "to");
    const { page, pageSize, skip, search } = parsePagination(sp);

    const where: Record<string, unknown> = {};
    if (category && category !== "ALL") where.category = category;
    if (from || to) {
      const dateFilter: Record<string, Date> = {};
      if (from) dateFilter.gte = parseDay(from);
      if (to) dateFilter.lte = parseDay(to);
      where.expenseDate = dateFilter;
    }
    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" } },
        { vendor: { contains: search, mode: "insensitive" } },
        { category: { contains: search, mode: "insensitive" } },
        { notes: { contains: search, mode: "insensitive" } },
      ];
    }

    const [items, total, agg] = await Promise.all([
      prisma.expenditure.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: [{ expenseDate: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      }),
      prisma.expenditure.count({ where }),
      prisma.expenditure.aggregate({
        where,
        _sum: { amount: true },
      }),
    ]);

    return NextResponse.json({
      items: items.map((e) => ({ ...e, amount: toNum(e.amount) })),
      total,
      totalExpenditure: toNum(agg._sum.amount),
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
    const body = await req.json();
    const parsed = expenditureSchema.parse(body);

    const item = await prisma.$transaction(async (tx) => {
      const e = await tx.expenditure.create({
        data: {
          expenseDate: parseDay(parsed.expenseDate ?? todayIST()),
          title: parsed.title,
          category: parsed.category,
          amount: Math.round(parsed.amount * 100) / 100,
          mode: parsed.mode,
          vendor: parsed.vendor?.trim() || null,
          notes: parsed.notes?.trim() || null,
          createdById: session.userId,
        },
      });
      await logAudit(tx, session, "CREATE", "Expenditure", e.id, `Added expense "${e.title}" ${fmtMoney(toNum(e.amount))} (${e.category})`);
      return e;
    });

    return NextResponse.json(
      { item: { ...item, amount: toNum(item.amount) } },
      { status: 201 }
    );
  } catch (error) {
    return handleApiError(error);
  }
}
