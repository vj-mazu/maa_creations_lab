import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, HttpError, toNum } from "@/lib/api-utils";
import { formatDay } from "@/lib/dates";
import { logAudit } from "@/lib/audit";

/** Remove a wrong rate-history row (admin). Saved entries keep their rates. */
export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string; rateId: string }> }
) {
  try {
    const session = await requireAdmin();
    const { id, rateId } = await context.params;
    await prisma.$transaction(async (tx) => {
      const row = await tx.customerRate.findUnique({
        where: { id: rateId },
        include: { masterItem: { select: { name: true } }, customer: { select: { name: true } } },
      });
      if (!row || row.customerId !== id) throw new HttpError(404, "Rate not found");
      await tx.customerRate.delete({ where: { id: rateId } });
      await logAudit(
        tx,
        session,
        "RATE_DELETE",
        "Customer",
        id,
        `Removed rate ${row.masterItem.name} ₹${toNum(row.rate)} (from ${formatDay(row.effectiveFrom)}) for ${row.customer.name}`
      );
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
