import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/auth";
import { handleApiError, HttpError } from "@/lib/api-utils";
import { logAudit } from "@/lib/audit";
import { billNoLabel } from "@/lib/money";

const schema = z.object({ reason: z.string().trim().min(3, "Give a reason for cancelling").max(300) });

/**
 * Cancel a bill (admin). The bill number is kept (never reused); its entries
 * are released back to "unbilled" so they can be corrected and billed again.
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdmin();
    const { id } = await context.params;
    const { reason } = schema.parse(await req.json());

    await prisma.$transaction(async (tx) => {
      const bill = await tx.bill.findUnique({ where: { id } });
      if (!bill) throw new HttpError(404, "Bill not found");
      if (bill.status === "CANCELLED") throw new HttpError(400, "Bill is already cancelled");
      const released = await tx.dataEntry.updateMany({ where: { billId: id }, data: { billId: null } });
      await tx.bill.update({
        where: { id },
        data: { status: "CANCELLED", cancelledAt: new Date(), cancelReason: reason },
      });
      await logAudit(
        tx,
        session,
        "CANCEL",
        "Bill",
        id,
        `Cancelled bill ${billNoLabel(bill.billNo)} of ${bill.customerName} (${released.count} entries released): ${reason}`
      );
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
