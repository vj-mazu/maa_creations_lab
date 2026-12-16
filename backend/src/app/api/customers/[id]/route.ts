import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin, requireAuth } from "@/lib/auth";
import { handleApiError, HttpError } from "@/lib/api-utils";
import { parseDay, todayIST } from "@/lib/dates";
import { customerTotals } from "@/lib/billing";
import { resolveRates } from "@/lib/rates";
import { logAudit } from "@/lib/audit";

const updateCustomerSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  phone: z.string().max(40).optional().nullable(),
  email: z.string().email().optional().or(z.literal("")).nullable(),
  address: z.string().max(300).optional().nullable(),
  gstNumber: z.string().max(40).optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
  isActive: z.boolean().optional(),
});

/** Customer profile + exact totals. (Entries/payments are loaded separately, paged by date.) */
export async function GET(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAuth();
    const { id } = await context.params;
    const customer = await prisma.customer.findUnique({ where: { id } });
    if (!customer) throw new HttpError(404, "Customer not found");

    const [totals, rates, items, billCount] = await Promise.all([
      customerTotals(prisma, id),
      resolveRates(prisma, id, parseDay(todayIST())),
      prisma.masterItem.findMany({ select: { id: true, name: true, category: true } }),
      prisma.bill.count({ where: { customerId: id, status: "ACTIVE" } }),
    ]);
    const itemMap = new Map(items.map((i) => [i.id, i]));

    return NextResponse.json({
      item: {
        ...customer,
        ...totals,
        billCount,
        rates: [...rates].map(([masterItemId, r]) => ({
          masterItemId,
          name: itemMap.get(masterItemId)?.name ?? "",
          category: itemMap.get(masterItemId)?.category ?? "",
          rate: r.rate,
          effectiveFrom: r.effectiveFrom,
        })),
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAuth();
    const { id } = await context.params;
    const parsed = updateCustomerSchema.parse(await req.json());

    const updated = await prisma.$transaction(async (tx) => {
      const data: Record<string, unknown> = {};
      if (parsed.name !== undefined) data.name = parsed.name.trim();
      if (parsed.phone !== undefined) data.phone = parsed.phone?.trim() || null;
      if (parsed.email !== undefined) data.email = parsed.email?.trim() || null;
      if (parsed.address !== undefined) data.address = parsed.address?.trim() || null;
      if (parsed.gstNumber !== undefined) data.gstNumber = parsed.gstNumber?.trim() || null;
      if (parsed.notes !== undefined) data.notes = parsed.notes?.trim() || null;
      if (parsed.isActive !== undefined) data.isActive = parsed.isActive;
      const c = await tx.customer.update({ where: { id }, data });
      await logAudit(tx, session, "UPDATE", "Customer", id, `Updated customer ${c.name}`, data as object);
      return c;
    });
    return NextResponse.json({ item: updated });
  } catch (error) {
    return handleApiError(error);
  }
}

/** Only customers with NO entries, payments or bills can be deleted. Others: deactivate. */
export async function DELETE(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin();
    const { id } = await context.params;
    await prisma.$transaction(async (tx) => {
      const c = await tx.customer.findUnique({
        where: { id },
        include: { _count: { select: { dataEntries: true, payments: true, bills: true } } },
      });
      if (!c) throw new HttpError(404, "Customer not found");
      const { dataEntries, payments, bills } = c._count;
      if (dataEntries + payments + bills > 0) {
        throw new HttpError(
          409,
          `${c.name} has ${dataEntries} entries, ${payments} payments and ${bills} bills. Their history must be kept — deactivate the customer instead.`
        );
      }
      await tx.customer.delete({ where: { id } });
      await logAudit(tx, session, "DELETE", "Customer", id, `Deleted customer ${c.name}`);
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
