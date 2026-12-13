import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth";
import { handleApiError, HttpError, toNum, zDay } from "@/lib/api-utils";
import { dayString, formatDay, parseDay } from "@/lib/dates";
import { resolveRates } from "@/lib/rates";
import { logAudit } from "@/lib/audit";

const schema = z.object({
  effectiveFrom: zDay,
  rates: z
    .array(z.object({ masterItemId: z.string().min(1), rate: z.number().min(0).max(10_000_000) }))
    .min(1, "Enter at least one rate"),
});

/** Full rate history for a customer, newest first per item. */
export async function GET(_req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAuth();
    const { id } = await context.params;
    const rows = await prisma.customerRate.findMany({
      where: { customerId: id },
      orderBy: [{ masterItemId: "asc" }, { effectiveFrom: "desc" }],
      include: { masterItem: { select: { id: true, name: true, category: true, isActive: true } } },
    });
    return NextResponse.json({
      items: rows.map((r) => ({
        id: r.id,
        masterItemId: r.masterItemId,
        name: r.masterItem.name,
        category: r.masterItem.category,
        rate: toNum(r.rate),
        effectiveFrom: dayString(r.effectiveFrom),
        createdAt: r.createdAt,
      })),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * Set new rates from a date. Existing entries are NEVER changed here.
 * The response lists unbilled entries on/after that date whose saved rate
 * differs, so the user can choose to re-price them explicitly.
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAuth();
    const { id } = await context.params;
    const parsed = schema.parse(await req.json());
    const from = parseDay(parsed.effectiveFrom);

    const result = await prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findUnique({ where: { id }, select: { name: true } });
      if (!customer) throw new HttpError(404, "Customer not found");

      const itemIds = parsed.rates.map((r) => r.masterItemId);
      const items = await tx.masterItem.findMany({ where: { id: { in: itemIds } } });
      if (items.length !== new Set(itemIds).size) throw new HttpError(400, "Unknown item in rates");
      const names = new Map(items.map((i) => [i.id, i.name]));

      const current = await resolveRates(tx, id, from, itemIds);
      const changes: { item: string; from: number | null; to: number }[] = [];
      for (const r of parsed.rates) {
        const cur = current.get(r.masterItemId);
        if (cur && cur.rate === r.rate) continue; // unchanged
        await tx.customerRate.upsert({
          where: {
            customerId_masterItemId_effectiveFrom: {
              customerId: id,
              masterItemId: r.masterItemId,
              effectiveFrom: from,
            },
          },
          update: { rate: r.rate },
          create: { customerId: id, masterItemId: r.masterItemId, rate: r.rate, effectiveFrom: from },
        });
        changes.push({ item: names.get(r.masterItemId) ?? r.masterItemId, from: cur?.rate ?? null, to: r.rate });
      }

      if (changes.length) {
        await logAudit(
          tx,
          session,
          "RATE_CHANGE",
          "Customer",
          id,
          `Rates for ${customer.name} from ${formatDay(from)}: ` +
            changes.map((c) => `${c.item} ${c.from ?? "-"} → ${c.to}`).join(", "),
          { effectiveFrom: parsed.effectiveFrom, changes }
        );
      }
      return { changes };
    });

    const impact = await rateImpact(id, from);
    return NextResponse.json({ ...result, ...impact });
  } catch (error) {
    return handleApiError(error);
  }
}

/** Entries on/after `from` whose saved rate differs from the rate history now. */
async function rateImpact(customerId: string, from: Date) {
  const entries = await prisma.dataEntry.findMany({
    where: { customerId, entryDate: { gte: from } },
    orderBy: { entryDate: "asc" },
  });
  const unbilled: { id: string; entryDate: string; currentTotal: number; newTotal: number }[] = [];
  let billedDifferent = 0;
  const cache = new Map<number, Awaited<ReturnType<typeof resolveRates>>>();
  for (const e of entries) {
    const key = e.entryDate.getTime();
    if (!cache.has(key)) cache.set(key, await resolveRates(prisma, customerId, e.entryDate));
    const rates = cache.get(key)!;
    let newPaise = 0;
    let differs = false;
    for (const [idField, qtyField, rateField] of [
      ["sheetId", "sheetPages", "sheetRate"],
      ["coverPageId", "coverPageQty", "coverPageRate"],
      ["specialSheetId", "specialSheetQty", "specialSheetRate"],
    ] as const) {
      const itemId = e[idField];
      if (!itemId) continue;
      const saved = toNum(e[rateField]);
      const r = rates.get(itemId)?.rate ?? saved;
      if (r !== saved) differs = true;
      newPaise += e[qtyField] * Math.round(r * 100);
    }
    if (!differs) continue;
    if (e.billId) billedDifferent++;
    else
      unbilled.push({
        id: e.id,
        entryDate: dayString(e.entryDate),
        currentTotal: toNum(e.totalAmount),
        newTotal: newPaise / 100,
      });
  }
  return { unbilledToReprice: unbilled, billedNotChanged: billedDifferent };
}
