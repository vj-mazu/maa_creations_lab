import { NextRequest, NextResponse } from "next/server";
import { PaymentMode } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, HttpError, toNum, zDay } from "@/lib/api-utils";
import { dayString, parseDay } from "@/lib/dates";
import { logAudit } from "@/lib/audit";
import { assertWithinJobPending } from "@/lib/billing";
import { fmtMoney } from "@/lib/money";

const updatePaymentSchema = z.object({
  paymentDate: zDay.optional(),
  amount: z.number().positive().max(100_000_000).optional(),
  mode: z.nativeEnum(PaymentMode).optional(),
  reference: z.string().max(120).optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
});

/** Editing a payment changes balances, so it is admin-only and audited. */
export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin();
    const { id } = await context.params;
    const parsed = updatePaymentSchema.parse(await req.json());

    const payment = await prisma.$transaction(async (tx) => {
      const before = await tx.payment.findUnique({ where: { id }, include: { customer: { select: { name: true } } } });
      if (!before) throw new HttpError(404, "Payment not found");
      if (parsed.amount !== undefined && before.entryId) {
        // take this payment out of the maths first, so a correction is not counted against itself
        await tx.payment.update({ where: { id }, data: { amount: 0 } });
        const job = await tx.dataEntry.findUnique({ where: { id: before.entryId }, select: { jobNo: true } });
        await assertWithinJobPending(tx, before.customerId, before.entryId, job?.jobNo ?? "", parsed.amount);
      }
      const data: Record<string, unknown> = {};
      if (parsed.paymentDate !== undefined) data.paymentDate = parseDay(parsed.paymentDate);
      if (parsed.amount !== undefined) data.amount = Math.round(parsed.amount * 100) / 100;
      if (parsed.mode !== undefined) data.mode = parsed.mode;
      if (parsed.reference !== undefined) data.reference = parsed.reference?.trim() || null;
      if (parsed.notes !== undefined) data.notes = parsed.notes?.trim() || null;
      const p = await tx.payment.update({ where: { id }, data });
      await logAudit(
        tx,
        session,
        "UPDATE",
        "Payment",
        id,
        `Edited payment of ${before.customer.name}: ${fmtMoney(toNum(before.amount))} → ${fmtMoney(toNum(p.amount))}`,
        { before: { amount: toNum(before.amount), date: dayString(before.paymentDate), mode: before.mode } }
      );
      return p;
    });
    return NextResponse.json({
      item: { ...payment, paymentDate: dayString(payment.paymentDate), amount: toNum(payment.amount) },
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin();
    const { id } = await context.params;
    await prisma.$transaction(async (tx) => {
      const p = await tx.payment.findUnique({ where: { id }, include: { customer: { select: { name: true } } } });
      if (!p) throw new HttpError(404, "Payment not found");
      await tx.payment.delete({ where: { id } });
      await logAudit(
        tx,
        session,
        "DELETE",
        "Payment",
        id,
        `Deleted payment ${fmtMoney(toNum(p.amount))} (${p.mode}, ${dayString(p.paymentDate)}) of ${p.customer.name}`,
        { amount: toNum(p.amount), date: dayString(p.paymentDate), mode: p.mode, reference: p.reference }
      );
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
