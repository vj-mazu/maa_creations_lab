import { DataEntry, MasterCategory, Prisma, type PrismaClient } from "@prisma/client";
import { HttpError, readDayParam, toNum } from "./api-utils";
import { formatDay, parseDay } from "./dates";
import { fromPaise, toPaise } from "./money";
import { resolveRates } from "./rates";

type Db = Prisma.TransactionClient;

export interface EntryInput {
  customerId: string;
  entryDate: Date;
  sheetId: string | null;
  sheetPages: number;
  coverPageId: string | null;
  coverPageQty: number;
  specialSheetId: string | null;
  specialSheetQty: number;
  notes: string | null;
}

const SLOTS = [
  { key: "sheet", idField: "sheetId", qtyField: "sheetPages", category: MasterCategory.SHEET, label: "Sheet", qtyLabel: "pages" },
  { key: "coverPage", idField: "coverPageId", qtyField: "coverPageQty", category: MasterCategory.COVER_PAGE, label: "Cover page", qtyLabel: "quantity" },
  { key: "specialSheet", idField: "specialSheetId", qtyField: "specialSheetQty", category: MasterCategory.SPECIAL_SHEET, label: "Special sheet", qtyLabel: "quantity" },
] as const;

/**
 * Builds the stored values (rates, amounts, name snapshots) for an entry.
 *
 * Rate rules — these are what keep bills accurate:
 *  - New entry: rate = the customer's rate that applied ON the entry date.
 *  - Editing: the SAVED rate is kept, unless the item, customer or date changed,
 *    or `reprice` is explicitly requested. A later rate change never alters
 *    an existing entry by itself.
 *  - No rate set for that item/customer/date -> error (never a silent ₹0).
 */
export async function buildEntryData(
  db: Db,
  input: EntryInput,
  existing: DataEntry | null,
  reprice = false
) {
  const ids = SLOTS.map((s) => input[s.idField]).filter((x): x is string => Boolean(x));
  if (ids.length === 0) {
    throw new HttpError(400, "Select at least one item (sheet, cover page or special sheet).");
  }

  const items = await db.masterItem.findMany({ where: { id: { in: ids } } });
  const itemMap = new Map(items.map((i) => [i.id, i]));
  const rates = await resolveRates(db, input.customerId, input.entryDate, ids);

  const sameContext =
    existing !== null &&
    existing.customerId === input.customerId &&
    existing.entryDate.getTime() === input.entryDate.getTime();

  const data: Record<string, unknown> = {};
  let totalPaise = 0;

  for (const slot of SLOTS) {
    const id = input[slot.idField];
    const rateField = `${slot.key}Rate`;
    const amountField = `${slot.key}Amount`;
    const nameField = `${slot.key}Name`;

    if (!id) {
      data[slot.idField] = null;
      data[slot.qtyField] = 0;
      data[rateField] = 0;
      data[amountField] = 0;
      data[nameField] = null;
      continue;
    }

    const qty = input[slot.qtyField];
    const item = itemMap.get(id);
    if (!item) throw new HttpError(400, `${slot.label} item not found.`);
    if (item.category !== slot.category) {
      throw new HttpError(400, `"${item.name}" is not a ${slot.label.toLowerCase()} item.`);
    }
    if (!Number.isInteger(qty) || qty <= 0) {
      throw new HttpError(400, `Enter ${slot.qtyLabel} for ${slot.label.toLowerCase()} "${item.name}".`);
    }

    const unchangedItem = existing !== null && existing[slot.idField] === id;
    const keepSavedRate = sameContext && unchangedItem && !reprice;

    let rate: number;
    let name: string;
    if (keepSavedRate) {
      rate = toNum(existing![rateField as keyof DataEntry]);
      name = (existing![nameField as keyof DataEntry] as string | null) ?? item.name;
    } else {
      if (!item.isActive && !unchangedItem) {
        throw new HttpError(400, `"${item.name}" is inactive. Activate it in Master Creation first.`);
      }
      const r = rates.get(id);
      if (!r) {
        throw new HttpError(
          400,
          `No rate set for ${slot.label.toLowerCase()} "${item.name}" for this customer on ${formatDay(
            input.entryDate
          )}. Add the rate in Customers & Rates first.`
        );
      }
      rate = r.rate;
      name = unchangedItem
        ? ((existing![nameField as keyof DataEntry] as string | null) ?? item.name)
        : item.name;
    }

    const amountPaise = qty * toPaise(rate);
    totalPaise += amountPaise;
    data[slot.idField] = id;
    data[slot.qtyField] = qty;
    data[rateField] = rate;
    data[amountField] = fromPaise(amountPaise);
    data[nameField] = name;
  }

  return {
    customerId: input.customerId,
    entryDate: input.entryDate,
    notes: input.notes,
    ...data,
    totalAmount: fromPaise(totalPaise),
  } as Prisma.DataEntryUncheckedCreateInput;
}

export const entryInclude = {
  customer: { select: { id: true, name: true } },
  bill: { select: { id: true, billNo: true } },
  createdBy: { select: { name: true } },
  advances: { select: { amount: true } },
} satisfies Prisma.DataEntryInclude;

type EntryWithInclude = Prisma.DataEntryGetPayload<{ include: typeof entryInclude }>;

export function serializeEntry(e: EntryWithInclude | DataEntry) {
  const adv = "advances" in e ? e.advances : [];
  const { advances: _omit, ...rest } = e as EntryWithInclude;
  void _omit;
  return {
    ...rest,
    advance: adv.reduce((s, a) => s + Math.round(toNum(a.amount) * 100), 0) / 100,
    entryDate: e.entryDate.toISOString().slice(0, 10),
    sheetRate: toNum(e.sheetRate),
    sheetAmount: toNum(e.sheetAmount),
    coverPageRate: toNum(e.coverPageRate),
    coverPageAmount: toNum(e.coverPageAmount),
    specialSheetRate: toNum(e.specialSheetRate),
    specialSheetAmount: toNum(e.specialSheetAmount),
    totalAmount: toNum(e.totalAmount),
  };
}

/** Lines for bills / ledgers, using the names & rates SAVED on the entry. */
export function entryLines(e: ReturnType<typeof serializeEntry>) {
  const lines: { kind: string; name: string; qty: number; unit: string; rate: number; amount: number }[] = [];
  if (e.sheetPages > 0)
    lines.push({ kind: "Sheet", name: e.sheetName ?? "Sheet", qty: e.sheetPages, unit: "pages", rate: e.sheetRate, amount: e.sheetAmount });
  if (e.coverPageQty > 0)
    lines.push({ kind: "Cover", name: e.coverPageName ?? "Cover page", qty: e.coverPageQty, unit: "pcs", rate: e.coverPageRate, amount: e.coverPageAmount });
  if (e.specialSheetQty > 0)
    lines.push({ kind: "Special", name: e.specialSheetName ?? "Special sheet", qty: e.specialSheetQty, unit: "pcs", rate: e.specialSheetRate, amount: e.specialSheetAmount });
  return lines;
}

/** Filters of the jobs list, validated once and used by both the normal and the payment-status query. */
export interface EntryFilters {
  customerId?: string;
  from?: string;
  to?: string;
  billed?: "unbilled" | "billed";
  billId?: string;
  search: string;
}

export function readEntryFilters(sp: URLSearchParams, search: string): EntryFilters {
  const billed = sp.get("billed");
  return {
    customerId: sp.get("customerId") || undefined,
    from: readDayParam(sp, "from"),
    to: readDayParam(sp, "to"),
    billed: billed === "unbilled" || billed === "billed" ? billed : undefined,
    billId: sp.get("billId") || undefined,
    search,
  };
}

/** "job 125" and "125" both find job 125 */
const jobTerm = (search: string) => search.replace(/^\s*job\s*/i, "");
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");

/** Customers whose NAME matches (small table), so the big jobs table is searched by customerId, not by a join. */
export async function customerIdsMatching(db: Prisma.TransactionClient | PrismaClient, search: string) {
  const rows = await db.customer.findMany({ where: { name: { contains: search, mode: "insensitive" } }, select: { id: true } });
  return rows.map((r) => r.id);
}

export async function entryWhere(db: Prisma.TransactionClient | PrismaClient, f: EntryFilters): Promise<Prisma.DataEntryWhereInput> {
  const where: Prisma.DataEntryWhereInput = {};
  if (f.customerId) where.customerId = f.customerId;
  if (f.from || f.to) {
    where.entryDate = { ...(f.from ? { gte: parseDay(f.from) } : {}), ...(f.to ? { lte: parseDay(f.to) } : {}) };
  }
  if (f.billed === "unbilled") where.billId = null;
  if (f.billed === "billed") where.billId = { not: null };
  if (f.billId) where.billId = f.billId;
  if (f.search) {
    const ids = await customerIdsMatching(db, f.search);
    const contains = { contains: f.search, mode: "insensitive" as const };
    where.OR = [
      ...(ids.length ? [{ customerId: { in: ids } }] : []),
      { notes: contains },
      { sheetName: contains },
      { coverPageName: contains },
      { specialSheetName: contains },
      { jobNo: { contains: jobTerm(f.search), mode: "insensitive" as const } },
    ];
  }
  return where;
}

/**
 * A plain day as text for raw SQL, cast with ::timestamp. (A JS Date is sent as timestamptz and then shifted by the
 * database time zone, which silently dropped the first day of every date range.)
 */
export function dayText(s: string): string {
  parseDay(s); // validates YYYY-MM-DD
  return s;
}

/** The same filters as SQL conditions on the jobs table aliased `a` (used by the payment-status query). */
export async function entryFilterSql(db: Prisma.TransactionClient | PrismaClient, f: EntryFilters, a: string) {
  const col = (c: string) => Prisma.raw(`${a}."${c}"`);
  const parts: Prisma.Sql[] = [];
  if (f.customerId) parts.push(Prisma.sql`${col("customerId")} = ${f.customerId}`);
  if (f.from) parts.push(Prisma.sql`${col("entryDate")} >= ${dayText(f.from)}::timestamp`);
  if (f.to) parts.push(Prisma.sql`${col("entryDate")} <= ${dayText(f.to)}::timestamp`);
  if (f.billed === "unbilled") parts.push(Prisma.sql`${col("billId")} IS NULL`);
  if (f.billed === "billed") parts.push(Prisma.sql`${col("billId")} IS NOT NULL`);
  if (f.billId) parts.push(Prisma.sql`${col("billId")} = ${f.billId}`);
  if (f.search) {
    const ids = await customerIdsMatching(db, f.search);
    const like = `%${escapeLike(f.search)}%`;
    const jobLike = `%${escapeLike(jobTerm(f.search))}%`;
    parts.push(Prisma.sql`(
      ${ids.length ? Prisma.sql`${col("customerId")} = ANY(${ids}::text[]) OR` : Prisma.empty}
      ${col("notes")} ILIKE ${like} OR ${col("sheetName")} ILIKE ${like} OR ${col("coverPageName")} ILIKE ${like}
      OR ${col("specialSheetName")} ILIKE ${like} OR ${col("jobNo")} ILIKE ${jobLike}
    )`);
  }
  return parts.length ? Prisma.join(parts, " AND ") : Prisma.sql`TRUE`;
}

/** A customer cannot have two jobs with the same job number. */
export async function assertJobNoFree(tx: Prisma.TransactionClient, customerId: string, jobNo: string, exceptId: string | null) {
  const clash = await tx.dataEntry.findFirst({
    where: { customerId, jobNo: { equals: jobNo, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { entryDate: true },
  });
  if (clash) throw new HttpError(409, `Job ${jobNo} already exists for this customer (dated ${formatDay(clash.entryDate)}). Use a different job number.`);
}
