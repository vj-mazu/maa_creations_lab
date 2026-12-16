import { NextRequest, NextResponse } from "next/server";
import { PaymentMode } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin, requireAuth } from "@/lib/auth";
import { handleApiError, HttpError, toNum, zDay } from "@/lib/api-utils";
import { dayString, parseDay } from "@/lib/dates";
import { logAudit } from "@/lib/audit";
import { fmtMoney } from "@/lib/money";

const updateExpenditureSchema = z.object({
  expenseDate: zDay.optional(),
  title: z.string().trim().min(1).max(180).optional(),
  category: z.string().trim().min(1).max(80).optional(),
  amount: z.number().positive().max(100_000_000).optional(),
  mode: z.nativeEnum(PaymentMode).optional(),
  vendor: z.string().max(150).optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
});

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAuth();
    const { id } = await context.params;
    const parsed = updateExpenditureSchema.parse(await req.json());

    const data: Record<string, unknown> = {};
    if (parsed.expenseDate !== undefined) data.expenseDate = parseDay(parsed.expenseDate);
    if (parsed.title !== undefined) data.title = parsed.title;
    if (parsed.category !== undefined) data.category = parsed.category;
    if (parsed.amount !== undefined) data.amount = Math.round(parsed.amount * 100) / 100;
    if (parsed.mode !== undefined) data.mode = parsed.mode;
    if (parsed.vendor !== undefined) data.vendor = parsed.vendor?.trim() || null;
    if (parsed.notes !== undefined) data.notes = parsed.notes?.trim() || null;

    const item = await prisma.$transaction(async (tx) => {
      const before = await tx.expenditure.findUnique({ where: { id } });
      if (!before) throw new HttpError(404, "Expense not found");
      const e = await tx.expenditure.update({ where: { id }, data });
      await logAudit(
        tx,
        session,
        "UPDATE",
        "Expenditure",
        id,
        `Edited expense "${before.title}": ${fmtMoney(toNum(before.amount))} → ${fmtMoney(toNum(e.amount))}`,
        { before: { title: before.title, amount: toNum(before.amount), date: dayString(before.expenseDate), category: before.category } }
      );
      return e;
    });
    return NextResponse.json({ item: { ...item, amount: toNum(item.amount) } });
  } catch (error) {
    return handleApiError(error);
  }
}

/** Admin only: deleting an expense changes the cash figures. */
export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin();
    const { id } = await context.params;
    await prisma.$transaction(async (tx) => {
      const e = await tx.expenditure.findUnique({ where: { id } });
      if (!e) throw new HttpError(404, "Expense not found");
      await tx.expenditure.delete({ where: { id } });
      await logAudit(
        tx,
        session,
        "DELETE",
        "Expenditure",
        id,
        `Deleted expense "${e.title}" ${fmtMoney(toNum(e.amount))} (${dayString(e.expenseDate)})`,
        { title: e.title, category: e.category, amount: toNum(e.amount), date: dayString(e.expenseDate) }
      );
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
