import { MasterCategory, Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { dayString } from "./dates";
import { money } from "./money";

type Db = Prisma.TransactionClient | typeof prisma;

export interface ResolvedRate {
  rate: number;
  effectiveFrom: string; // YYYY-MM-DD
  rateId: string;
}

/**
 * The rate that applies to each item for this customer ON `day`:
 * the latest rate row whose effectiveFrom <= day.
 * Items with no applicable rate are simply absent from the map.
 */
export async function resolveRates(
  db: Db,
  customerId: string,
  day: Date,
  itemIds?: string[]
): Promise<Map<string, ResolvedRate>> {
  const rows = await db.customerRate.findMany({
    where: {
      customerId,
      effectiveFrom: { lte: day },
      ...(itemIds ? { masterItemId: { in: itemIds } } : {}),
    },
    orderBy: [{ masterItemId: "asc" }, { effectiveFrom: "desc" }],
  });
  const map = new Map<string, ResolvedRate>();
  for (const r of rows) {
    if (!map.has(r.masterItemId)) {
      map.set(r.masterItemId, {
        rate: money(r.rate),
        effectiveFrom: dayString(r.effectiveFrom),
        rateId: r.id,
      });
    }
  }
  return map;
}

export const CATEGORY_LABEL: Record<MasterCategory, string> = {
  SHEET: "Sheet",
  COVER_PAGE: "Cover Page",
  SPECIAL_SHEET: "Special Sheet",
};

/** Sentinel effective date meaning "from the beginning". */
export const BEGINNING_DAY = "2000-01-01";
