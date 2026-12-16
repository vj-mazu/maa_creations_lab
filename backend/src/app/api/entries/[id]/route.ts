import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, HttpError, toNum, zDay } from "@/lib/api-utils";
import { dayString, parseDay } from "@/lib/dates";
import { assertJobNoFree, buildEntryData, entryInclude, serializeEntry } from "@/lib/entries";
import { logAudit } from "@/lib/audit";
import { billNoLabel, fmtMoney } from "@/lib/money";

const updateEntrySchema = z.object({
  jobNo: z.string().trim().min(1, "Job number is required").max(40).optional(),
  entryDate: zDay.optional(),
  customerId: z.string().min(1).optional(),
  sheetId: z.string().optional().nullable(),
  sheetPages: z.number().int().min(0).optional(),
  coverPageId: z.string().optional().nullable(),
  coverPageQty: z.number().int().min(0).optional(),
  specialSheetId: z.string().optional().nullable(),
  specialSheetQty: z.number().int().min(0).optional(),
  notes: z.string().max(500).optional().nullable(),
  /** Explicitly re-apply the customer's rate as of the entry date. Off by default. */
  reprice: z.boolean().optional(),
});

async function loadUnlocked(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], id: string) {
  const existing = await tx.dataEntry.findUnique({
    where: { id },
    include: { bill: { select: { billNo: true } }, customer: { select: { name: true } } },
  });
  if (!existing) throw new HttpError(404, "Entry not found");
  if (existing.billId) {
    throw new HttpError(
      409,
      `This entry is in bill ${billNoLabel(existing.bill?.billNo ?? 0)} and is locked. Cancel that bill first if it must change.`
    );
  }
  return existing;
}

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAuth();
    const { id } = await context.params;
    const parsed = updateEntrySchema.parse(await req.json());

    const updated = await prisma.$transaction(async (tx) => {
      const existing = await loadUnlocked(tx, id);
      const customerId = parsed.customerId ?? existing.customerId;
      if (customerId !== existing.customerId) {
        const linked = await tx.payment.count({ where: { entryId: id } });
        if (linked > 0) {
          throw new HttpError(409, "This job has a payment recorded against it, so it cannot be moved to another customer. Delete or edit that payment first.");
        }
        const c = await tx.customer.findUnique({ where: { id: customerId }, select: { isActive: true } });
        if (!c) throw new HttpError(404, "Customer not found");
        if (!c.isActive) throw new HttpError(400, "Customer is inactive.");
      }
      const pick = <T,>(v: T | undefined, old: T) => (v !== undefined ? v : old);

      const data = await buildEntryData(
        tx,
        {
          customerId,
          entryDate: parsed.entryDate ? parseDay(parsed.entryDate) : existing.entryDate,
          sheetId: pick(parsed.sheetId, existing.sheetId) || null,
          sheetPages: pick(parsed.sheetPages, existing.sheetPages),
          coverPageId: pick(parsed.coverPageId, existing.coverPageId) || null,
          coverPageQty: pick(parsed.coverPageQty, existing.coverPageQty),
          specialSheetId: pick(parsed.specialSheetId, existing.specialSheetId) || null,
          specialSheetQty: pick(parsed.specialSheetQty, existing.specialSheetQty),
          notes: parsed.notes !== undefined ? parsed.notes?.trim() || null : existing.notes,
        },
        existing,
        parsed.reprice === true
      );

      // Write only if still unbilled (a bill may have claimed it since we checked).
      const jobNo = parsed.jobNo ?? existing.jobNo;
      await assertJobNoFree(tx, customerId, jobNo, id);
      const written = await tx.dataEntry.updateMany({ where: { id, billId: null }, data: { ...data, jobNo } });
      if (written.count !== 1) throw new HttpError(409, "This entry was just billed and is now locked.");
      const result = await tx.dataEntry.findUniqueOrThrow({ where: { id }, include: entryInclude });
      const before = toNum(existing.totalAmount);
      const after = toNum(result.totalAmount);
      await logAudit(
        tx,
        session,
        parsed.reprice ? "REPRICE" : "UPDATE",
        "Entry",
        id,
        `Edited entry of ${existing.customer.name} (${dayString(existing.entryDate)})` +
          (before !== after ? `: ${fmtMoney(before)} → ${fmtMoney(after)}` : ""),
        {
          before: {
            entryDate: dayString(existing.entryDate),
            sheetPages: existing.sheetPages,
            sheetRate: toNum(existing.sheetRate),
            coverPageQty: existing.coverPageQty,
            coverPageRate: toNum(existing.coverPageRate),
            specialSheetQty: existing.specialSheetQty,
            specialSheetRate: toNum(existing.specialSheetRate),
            totalAmount: before,
          },
          after: { totalAmount: after },
        }
      );
      return result;
    });

    return NextResponse.json({ item: serializeEntry(updated) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAuth();
    const { id } = await context.params;
    await prisma.$transaction(async (tx) => {
      const existing = await loadUnlocked(tx, id);
      const removed = await tx.dataEntry.deleteMany({ where: { id, billId: null } });
      if (removed.count !== 1) throw new HttpError(409, "This entry was just billed and is now locked.");
      await logAudit(
        tx,
        session,
        "DELETE",
        "Entry",
        id,
        `Deleted entry of ${existing.customer.name} (${dayString(existing.entryDate)}): ${fmtMoney(
          toNum(existing.totalAmount)
        )}`,
        serializeEntry(existing) as unknown as object
      );
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
