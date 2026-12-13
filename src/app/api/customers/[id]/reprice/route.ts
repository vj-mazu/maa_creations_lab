import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, HttpError, toNum } from "@/lib/api-utils";
import { buildEntryData } from "@/lib/entries";
import { logAudit } from "@/lib/audit";
import { fmtMoney } from "@/lib/money";

const schema = z.object({ entryIds: z.array(z.string().min(1)).min(1).max(1000) });

/** Explicitly re-price chosen UNBILLED entries using the rate for each entry's date. */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAuth();
    const { id } = await context.params;
    const { entryIds } = schema.parse(await req.json());

    const result = await prisma.$transaction(async (tx) => {
      const entries = await tx.dataEntry.findMany({ where: { id: { in: entryIds }, customerId: id } });
      if (entries.length !== entryIds.length) throw new HttpError(400, "Some entries were not found");
      const locked = entries.filter((e) => e.billId);
      if (locked.length) throw new HttpError(409, `${locked.length} of these entries are already billed and locked.`);

      let before = 0;
      let after = 0;
      for (const e of entries) {
        const data = await buildEntryData(
          tx,
          {
            customerId: e.customerId,
            entryDate: e.entryDate,
            sheetId: e.sheetId,
            sheetPages: e.sheetPages,
            coverPageId: e.coverPageId,
            coverPageQty: e.coverPageQty,
            specialSheetId: e.specialSheetId,
            specialSheetQty: e.specialSheetQty,
            notes: e.notes,
          },
          e,
          true
        );
        const written = await tx.dataEntry.updateMany({ where: { id: e.id, billId: null }, data });
        if (written.count !== 1) throw new HttpError(409, "An entry was just billed; nothing was changed. Please retry.");
        before += Math.round(toNum(e.totalAmount) * 100);
        after += Math.round(toNum(data.totalAmount) * 100);
      }
      await logAudit(
        tx,
        session,
        "REPRICE",
        "Customer",
        id,
        `Re-priced ${entries.length} unbilled entries: ${fmtMoney(before / 100)} → ${fmtMoney(after / 100)}`,
        { entryIds }
      );
      return { count: entries.length, before: before / 100, after: after / 100 };
    });
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
